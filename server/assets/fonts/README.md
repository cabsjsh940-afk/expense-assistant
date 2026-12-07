# PDF 中文字体

服务端生成 PDF 时需要嵌入中文字体，pdfkit 默认的 Helvetica 不含 CJK 字形。

本目录放置的是 **Noto Sans SC Subset OTF**（思源黑体简体中文子集版）：

| 文件 | 用途 | 体积 |
|---|---|---|
| `NotoSansSC-Regular.otf` | 正文 | 约 1.1 MB |
| `NotoSansSC-Bold.otf` | 标题与合计强调 | 约 1.2 MB |
| `OFL.txt` | SIL Open Font License 1.1 许可证，随字体分发时必须保留 | — |

- 来源：https://github.com/notofonts/noto-cjk（`Sans/SubsetOTF/SC/`）
- 许可：SIL Open Font License 1.1，允许商用与随产品分发
- 子集版覆盖常用汉字（约 8000 余字）。若遇到生僻字缺字，替换为完整版
  `Sans/OTF/SimplifiedChinese/NotoSansSC-Regular.otf`（约 9 MB）即可，
  或通过环境变量 `PDF_FONT_PATH` / `PDF_FONT_BOLD_PATH` 指向其他字体文件，无需改代码。

`Dockerfile` 中的 `COPY server ./server` 已经覆盖本目录，无需额外构建步骤。
