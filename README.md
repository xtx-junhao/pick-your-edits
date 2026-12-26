# 改稿我选 · Pick Your Edits

**左边看原稿，右边试改法。选哪一版，作者逐项决定。**

两位合作者给同一段论文提了不同的改法。你喜欢第一版的开头，又想保留第二版的比较。打开「改稿我选」，可以在两种建议之间来回试读，直接在右栏写出自己的第三版，再决定哪些段落和图表值得改。

*Compare manuscript revisions side by side in one offline HTML file. Preview alternatives, write your own version, and export your decisions. Text, figures and bilingual passages can share a single choice.*

## 先试一段

在这份虚构的观察记录里，两组阅览室的平均停留时间分别是 41 分钟和 32 分钟。原稿说“多一个插座让读者多停留了 9 分钟”。观察记录只支持两组之间的差别。你会保留两个均值，还是先写 9 分钟的差距？示例把两种写法留给你选。

## 生成第一份对照页

在仓库根目录运行下面两条命令。需要 Python 3.10 或更新版本和支持现代 JavaScript 的浏览器。生成器只用标准库，无需启动服务器或配置 API 密钥。

```sh
python scripts/build_review.py examples/review.json --check
python scripts/build_review.py examples/review.json review.html
```

双击打开新生成的 `review.html`。若目标已存在，换一个输出文件名。

1. 在第一项点方案旁的眼睛，查看两个版本。此时仍是待审。
2. 点右栏文字，写自己的版本，选择“仅存为候选”。换成英文阅读，再切回中英文。一个决定覆盖该项所有行。
3. 选择要采纳的版本。到第二项独立决定表题是否需要修改。
4. 打开选择清单，查看待审项，下载文字清单或已选版本包。撤回决定仍会保留已存候选。

[虚构原稿](examples/source.md)和[可运行清单](examples/review.json)配套使用。换成自己的材料时，在单独的本地目录准备输入。`sources` 用于计算版次指纹，原段、候选段和图片要在 JSON 里明确给出。工具不会自动从文档抽取修改意见或写回 Word。

## 原稿改过了，决定怎么办

同一底稿的方案更新时，使用 `--previous` 指向旧网页。生成器比较源文件指纹、轮次及每项内容。只有完整未变的项目才有资格沿用旧选择。能否实际恢复，取决于浏览器能否读取旧页的本地记录。换底稿或重新审阅时请使用新 `round`，省略 `--previous`。

[清单与版次说明](references/manifest.md)包括双语行、增删、图像、突出提示和更新命令。[合稿检查](references/decisions.md)说明怎样按版次、编号和选项读回决定。

## 选择合适的交付文件

| 需要 | 文件 | 注意 |
| --- | --- | --- |
| 交给合作者审阅 | 离线 HTML | 含所填原文、全部建议、说明和预览图 |
| 反馈文字决定 | 文字清单 | 含已采纳的自拟文字，无附件字节 |
| 反馈自拟稿与附件 | 已选版本包 | 列出全部决定，只带已采纳的自拟稿及所需附件，要与原审阅页配合 |
| 保存自己的草稿 | 私人备份 | 还包含未采纳的自拟稿和附件。当前没有一键导入功能 |

生成的页面没有远程脚本、字体或遥测。决定和自拟稿尝试保存在当前浏览器，存储受限时请在离开前导出。源文件和图像用别名显示。文件指纹、正文、图片或附件中的元数据仍可能识别材料，导出文件也没有加密。仅打开可信网页，分享前检查实际内容。不要把真实稿件、版本包或生成的网页提交到公开仓库。

## 作为技能使用

生成器可以独立运行。若要让助手准备清单和整理作者反馈，把解压后的 `pick-your-edits` 目录放到项目的 `.agents/skills/` 下。跨项目使用可选 `$HOME/.agents/skills/`。任选一处即可，保留 `agents/`、`assets/`、`scripts/` 和 `references/`。入口应直接位于 `.agents/skills/pick-your-edits/SKILL.md`。参见[技能入口](SKILL.md)与 [Codex 技能说明](https://developers.openai.com/codex/skills/)。

```text
用 $pick-your-edits 把原段和两套建议做成中英对照页。
每个问题独立选择，图和对应图注共用一个决定。先给我看网页，保留原稿。
```

## 复现测试

```sh
python -B -m unittest discover -s tests -v
```

可选的[浏览器测试](tests/browser.cjs)需要环境中已有 Node.js、Playwright 模块及兼容的 Chromium 浏览器。使用 Edge 时运行 `node tests/browser.cjs msedge`，已有 Playwright Chromium 时可省略频道。测试在临时目录生成合成输入，用隔离的浏览器上下文验证选择、迁移、编辑和导出。上述工具仅用于浏览器测试。

[MIT License](LICENSE)
