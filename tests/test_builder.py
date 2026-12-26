"""Exercise the offline builder with synthetic, temporary inputs."""
import base64
import copy
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "build_review.py"
spec = importlib.util.spec_from_file_location("builder", SCRIPT)
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)
PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)


class ReviewTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / "case"
        self.root.mkdir()
        self.source = self.root / "hidden-label.txt"
        self.source.write_bytes(b"Never embed this file body")
        self.manifest = self.root / "case.json"
        self.output = self.root / "result.html"
        self.data = json.loads((ROOT / "examples/review.json").read_text(encoding="utf8"))
        self.data["sources"] = [self.source.name]
        self.items = self.data["items"]
        self.row = self.items[0]["rows"][0]
        self.save()

    def save(self):
        self.manifest.write_text(json.dumps(self.data, ensure_ascii=False), encoding="utf-8-sig")
        return self.manifest

    def reject(self):
        with self.assertRaises(ValueError):
            builder.build(self.save(), self.output)
        self.assertFalse(self.output.exists())

    def test_example_is_runnable(self):
        self.assertEqual(builder.build(ROOT / "examples/review.json")[:2], (2, 3))

    def test_check_does_not_write(self):
        before = set(self.root.iterdir())
        result = subprocess.run([sys.executable, str(SCRIPT), str(self.manifest), "--check"],
                                check=True, capture_output=True)
        self.assertIn(b"2 items, 3 comparison rows", result.stdout)
        self.assertEqual(set(self.root.iterdir()), before)

    def test_only_aliases_and_fingerprints(self):
        builder.build(self.manifest, self.output)
        html = self.output.read_text(encoding="utf8")
        for value in (self.source.name, self.source.read_text(), str(self.root), "__REVIEW_DATA__"):
            self.assertNotIn(value, html)
        self.assertIn("source-01", html)
        self.assertIn(builder.fingerprint(self.source), html)

    def test_literal_html_is_data(self):
        self.data["title"] = "</script><b>sample</b>"
        html = builder.render(builder.prepare(self.save())).decode()
        self.assertNotIn(self.data["title"], html)
        self.assertIn(r"\u003c/script>", html)

    def test_no_overwrite(self):
        self.output.write_bytes(b"keep")
        with self.assertRaises(ValueError):
            builder.build(self.manifest, self.output)
        self.assertEqual(self.output.read_bytes(), b"keep")
        self.assertFalse(list(self.root.glob("*.tmp")))

    def test_duplicate_keys(self):
        self.manifest.write_text('{"title":"a","title":"b"}')
        with self.assertRaisesRegex(ValueError, "Duplicate JSON"):
            builder.prepare(self.manifest)

    def test_duplicate_item_ids(self):
        self.items.append(copy.deepcopy(self.items[0]))
        self.reject()

    def test_mistyped_key(self):
        self.row["language"] = "en"
        self.reject()

    def test_misaligned_options(self):
        self.row["after"].pop()
        self.reject()

    def test_all_sides_absent(self):
        self.row.update(before=None, after=[None, None])
        self.reject()

    def test_no_ambiguous_highlight(self):
        for marks in (["aa"], ["aaa", "ab"], ["missing"]):
            with self.subTest(marks=marks):
                self.row["before"] = {"text": "aaab", "mark": marks}
                self.reject()

    def test_outside_file_and_absolute_names(self):
        (self.root.parent / "outside.txt").write_bytes(b"outside")
        for value in ("../outside.txt", self.source.as_posix(), "//invalid/file", r"..\outside.txt"):
            with self.subTest(value=value):
                self.data["sources"] = [value]
                self.reject()

    def test_outside_preview(self):
        (self.root.parent / "outside.png").write_bytes(PNG)
        self.row["before"] = {"image": "../outside.png"}
        self.reject()

    def test_unsupported_image(self):
        self.row["before"] = {"image": self.source.name}
        self.reject()

    def test_image_reuse_and_anonymized_names(self):
        (self.root / "fig").mkdir()
        for name in ("first-private.png", "second-private.png"):
            (self.root / "fig" / name).write_bytes(PNG)
        self.row["after"] = [{"image": "fig/first-private.png"}, {"image": "fig/second-private.png"}]
        data = builder.prepare(self.save())
        self.assertEqual(len(data["assets"]), 1)
        self.assertNotIn("-private.png", json.dumps(data))
        self.assertEqual(base64.b64decode(next(iter(data["assets"].values())).split(",")[1]), PNG)

    def test_edition_stable_after_rename(self):
        original = builder.prepare(self.manifest)
        renamed = self.source.rename(self.root / "other.txt")
        self.data["sources"] = [renamed.name]
        self.assertEqual(builder.prepare(self.save()), original)

    def test_only_identical_items_carry_over(self):
        builder.build(self.manifest, self.output)
        self.items[0]["options"].reverse()
        for row in self.items[0]["rows"]:
            row["after"].reverse()
        page = builder.prepare(self.save(), self.output)
        self.assertEqual(page["previous"]["ids"], ["T1"])

    def test_round_isolation(self):
        builder.build(self.manifest, self.output)
        old = builder.prepare(self.manifest)
        self.data["round"] = "2"
        self.assertNotEqual(old["edition"], builder.prepare(self.save())["edition"])
        with self.assertRaisesRegex(ValueError, "round changed"):
            builder.prepare(self.manifest, self.output)

    def test_changed_source(self):
        builder.build(self.manifest, self.output)
        self.source.write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "Source files"):
            builder.prepare(self.manifest, self.output)

    def test_inconsistent_previous_edition(self):
        builder.build(self.manifest, self.output)
        self.output.write_bytes(self.output.read_bytes().replace(b'"id":"R1"', b'"id":"R9"'))
        with self.assertRaisesRegex(ValueError, "verify previous"):
            builder.prepare(self.manifest, self.output)


if __name__ == "__main__":
    unittest.main()
