"""Pick Your Edits | validate a manifest or build an offline manuscript comparison page."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path, PureWindowsPath
import re
import tempfile

ASSETS = Path(__file__).resolve().parents[1] / "assets"
SCHEMA = 2
CORE_FIELDS = ("schema", "title", "ui", "round", "sources", "items")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def filled(value):
    return isinstance(value, str) and bool(value.strip())


def fields(value, allowed, location):
    require(isinstance(value, dict), f"{location}: expected an object.")
    extra = set(value) - set(allowed.split())
    require(not extra, f"{location}: unknown fields {sorted(extra)}.")


def unique_keys(pairs):
    obj = {}
    for key, value in pairs:
        require(key not in obj, f"Duplicate JSON key: {key}.")
        obj[key] = value
    return obj


def fingerprint(path):
    sha = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1 << 20), b""):
            sha.update(chunk)
    return sha.hexdigest()


def edition_key(core):
    data = json.dumps(core, ensure_ascii=False, sort_keys=True).encode("utf-8")
    return hashlib.sha256(data).hexdigest()


def local_file(root, name):
    """Constrain input references, including symlink targets, to the manifest tree."""
    require(filled(name) and "\\" not in name and ":" not in name and "\0" not in name,
            "Use a local relative path with forward slashes.")
    require(not PureWindowsPath(name).anchor and ".." not in name.split("/"),
            "Input paths must stay inside the manifest directory.")
    path = (root / name).resolve()
    require(path.is_relative_to(root) and path.is_file(), "Missing or out-of-scope input file.")
    return path


def preview_type(data):
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if data.startswith(b"\xff\xd8\xff"):
        return "jpeg"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "webp"
    raise ValueError("Expected a PNG, JPEG or WebP preview.")


class Compiler:
    """Validate structure and convert local references to public-facing aliases."""
    def __init__(self, root):
        self.root = root.resolve()
        self.assets = {}
        self.images = {}

    def block(self, value, location):
        if value is None or filled(value):
            return value
        fields(value, "image text alt mark", location)
        block = dict(value)
        require(all(isinstance(v, str) for k, v in block.items() if k != "mark"),
                f"{location}: image, text and alt must be strings.")
        text = block.get("text", "")
        require(filled(block.get("image")) or filled(text), f"{location}: use null for an absent side.")
        if "mark" in block:
            marks = block["mark"]
            require(isinstance(marks, list) and
                    all(filled(m) and text.find(m) >= 0 and text.find(m) == text.rfind(m) for m in marks),
                    f"{location}: each highlight must occur exactly once.")
            spans = sorted((text.index(m), len(m)) for m in marks)
            require(all(a + n <= b for (a, n), (b, _) in zip(spans, spans[1:])),
                    f"{location}: overlapping highlights.")
        if "image" in block:
            path = local_file(self.root, block["image"])
            if path not in self.images:
                data = path.read_bytes()
                kind = preview_type(data)
                key = hashlib.sha256(data).hexdigest()
                if key not in self.assets:
                    self.assets[key] = f"data:image/{kind};base64," + base64.b64encode(data).decode("ascii")
                self.images[path] = key, f"figure-{key[:12]}.{kind}"
            block["image"], block["filename"] = self.images[path]
        return block

    def row(self, row, count, location):
        fields(row, "label before after lang", location)
        require(filled(row.get("label")) and "before" in row, f"{location}: supply label and before.")
        after = row.get("after")
        require(isinstance(after, list) and len(after) == count,
                f"{location}: supply exactly one after value per option.")
        require(row["before"] is not None or any(v is not None for v in after),
                f"{location}: empty on all sides.")
        lang = row.get("lang", "")
        require(isinstance(lang, str), f"{location}: invalid lang.")
        return {"label": row["label"], "lang": lang,
                "before": self.block(row["before"], f"{location}.before"),
                "after": [self.block(v, f"{location}.after[{i}]") for i, v in enumerate(after)]}

    def item(self, item, ui, ids, index):
        fields(item, "id title where issue context how options rows", f"items[{index}]")
        ident = item.get("id")
        require(filled(ident) and re.fullmatch(r"[A-Za-z0-9_-]{1,40}", ident) and ident not in ids,
                f"items[{index}]: missing, invalid or duplicate id.")
        ids.add(ident)
        info = {"id": ident}
        for field in ("title", "where", "issue"):
            require(filled(item.get(field)), f"{ident}: missing {field}.")
            info[field] = item[field]
        for field in ("context", "how"):
            if field in item:
                require(isinstance(item[field], str), f"{ident}: invalid {field}.")
                info[field] = item[field]
        opts = item.get("options", ["Revision" if ui == "en" else "修改稿"])
        require(isinstance(opts, list) and opts and all(filled(v) for v in opts)
                and len(set(v.strip() for v in opts)) == len(opts), f"{ident}: expected distinct option names.")
        rows = item.get("rows")
        require(isinstance(rows, list) and rows, f"{ident}: no comparison rows.")
        info["options"] = opts
        info["rows"] = [self.row(row, len(opts), f"{ident}.rows[{i}]") for i, row in enumerate(rows)]
        return info

    def compile(self, data):
        fields(data, "title ui round sources items", "manifest")
        require(filled(data.get("title")), "A review needs a title.")
        ui = data.get("ui", "zh")
        require(ui in ("zh", "en"), "ui must be zh or en.")
        round_id = data.get("round", "1")
        require(filled(round_id), "Use a nonempty string for round.")
        inputs = data.get("sources")
        require(isinstance(inputs, list) and inputs, "List the source files for this edition.")
        paths = [local_file(self.root, name) for name in inputs]
        require(len(set(paths)) == len(paths), "Duplicate source paths.")
        sources = [{"name": f"source-{i:02d}", "sha256": fingerprint(p)} for i, p in enumerate(paths, 1)]
        items = data.get("items")
        require(isinstance(items, list) and items, "No review items.")
        ids = set()
        return {"schema": SCHEMA, "title": data["title"], "ui": ui, "round": round_id, "sources": sources,
                "items": [self.item(item, ui, ids, i) for i, item in enumerate(items)]}


def previous_items(path, current):
    """Treat the old page as data only. Carry over whole, identical items."""
    html = path.read_text(encoding="utf-8-sig")
    match = re.search(r'<script type="application/json" id="review-data">(.*?)</script>', html, re.DOTALL)
    require(match, "Previous HTML lacks a review-data block.")
    prev = json.loads(match.group(1), object_pairs_hook=unique_keys)
    require(isinstance(prev, dict), "Invalid previous review.")
    core = {k: prev.get(k) for k in CORE_FIELDS}
    require(core["schema"] == SCHEMA and edition_key(core) == prev.get("edition"),
            "Cannot verify previous edition. Start a fresh review.")
    require(core["sources"] == current["sources"] and core["round"] == current["round"],
            "Source files or review round changed. Start a fresh review without --previous.")
    old = core["items"]
    require(isinstance(old, list) and all(isinstance(v, dict) and filled(v.get("id")) for v in old),
            "Invalid previous items.")
    by_id = {v["id"]: v for v in old}
    require(len(by_id) == len(old), "Duplicate previous ids.")
    unchanged = [v["id"] for v in current["items"] if by_id.get(v["id"]) == v]
    return {"edition": prev["edition"], "ids": unchanged}


def prepare(manifest, previous=None):
    data = json.loads(manifest.read_text(encoding="utf-8-sig"), object_pairs_hook=unique_keys)
    compiler = Compiler(manifest.parent)
    core = compiler.compile(data)
    page = dict(core, edition=edition_key(core), assets=compiler.assets)
    if previous is not None:
        prior = previous_items(previous, core)
        if prior["edition"] != page["edition"] and prior["ids"]:
            page["previous"] = prior
    return page


def render(page):
    view = (ASSETS / "review.html").read_text(encoding="utf-8")
    for slot, name in [("__TEXT_DIFF__", "text-diff.js"), ("__OWN_EDITOR__", "own-versions.js")]:
        require(view.count(slot) == 1, f"Missing or repeated template slot {slot}.")
        view = view.replace(slot, (ASSETS / name).read_text(encoding="utf-8"))
    require(view.count("__REVIEW_DATA__") == 1, "Missing or repeated payload slot.")
    payload = json.dumps(page, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    return view.replace("__REVIEW_DATA__", payload).encode("utf-8")


def write_new(output, content):
    """Publish a complete file without replacing any existing output or input."""
    require(output.suffix.lower() == ".html", "Choose a new .html file.")
    output.parent.mkdir(parents=True, exist_ok=True)
    temp = None
    try:
        with tempfile.NamedTemporaryFile(dir=output.parent, suffix=".tmp", delete=False) as f:
            temp = Path(f.name)
            f.write(content)
        try:
            os.link(temp, output)
        except FileExistsError:
            raise ValueError("Output exists. Choose a new .html file.") from None
        except OSError:
            # Filesystems without hard links still get exclusive creation.
            with output.open("xb") as stream:
                stream.write(content)
    finally:
        if temp is not None:
            temp.unlink(missing_ok=True)


def build(manifest, output=None, previous=None):
    page = prepare(manifest, previous)
    content = render(page)
    if output is not None:
        write_new(output, content)
    items = page["items"]
    return len(items), sum(len(i["rows"]) for i in items), page["edition"][:16]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("output", type=Path, nargs="?")
    parser.add_argument("--check", action="store_true", help="Validate without writing an HTML file")
    parser.add_argument("--previous", type=Path, help="Previous page for the same sources and review round")
    args = parser.parse_args()
    if args.check == (args.output is not None):
        parser.error("Choose an output path or --check, exclusively.")
    try:
        count, rows, key = build(args.manifest, args.output, args.previous)
    except (ValueError, OSError) as exc:
        parser.exit(2, f"{exc}\n")
    print(f"{count} items, {rows} comparison rows, edition {key}")


if __name__ == "__main__":
    main()
