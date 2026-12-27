# DSH 秘书 · 第三方软件声明

本插件的原创代码采用 [Apache-2.0](LICENSE)。以下组件各自保留原许可。此清单对应源码仓库的 [直接依赖](package.json) 及 [锁定版本](package-lock.json)，另列宿主提供的同级依赖。包名链接指向上游项目。表中声明文件的路径相对于 `node_modules/<包名>/`。

## 运行依赖

| 组件 | 版本 | 许可 | 包内声明 |
| --- | --- | --- | --- |
| [@xyflow/react](https://github.com/xyflow/xyflow) | 13.0.3 | MIT | `LICENSE` |
| [csv-parse](https://github.com/adaltas/node-csv) | 7.0.3 | MIT | `LICENSE` |
| [d3-hierarchy](https://github.com/d3/d3-hierarchy) | 3.1.2 | ISC | `LICENSE` |
| [exceljs](https://github.com/exceljs/exceljs) | 4.4.0 | MIT | `LICENSE` |
| [jszip](https://github.com/Stuk/jszip) | 3.10.2 | MIT OR GPL-3.0-or-later | `package.json`、`LICENSE.markdown` |
| [lucide-react](https://github.com/lucide-icons/lucide) | 1.79.0 | ISC，部分衍生图标另含 MIT 声明 | `LICENSE` |
| [mammoth](https://github.com/mwilliamson/mammoth.js) | 1.13.0 | BSD-2-Clause | `LICENSE` |
| [markdown-it](https://github.com/markdown-it/markdown-it) | 15.0.3 | MIT | `LICENSE` |
| [pdfjs-dist](https://github.com/mozilla/pdf.js) | 6.5.438 | Apache-2.0 | `LICENSE` |
| [sanitize-html](https://github.com/apostrophecms/apostrophe) | 2.18.2 | MIT | `LICENSE` |

JSZip 提供两种许可选择。上表保留了该版本清单中的原始表达式。Lucide 的 `LICENSE` 同时列出 Lucide Icons and Contributors 的 ISC 声明和源自 Feather 的图标清单及 Cole Bemis 的 MIT 声明。分发图标时请保留这两部分。

## 构建、测试与导图编辑器

| 组件 | 版本 | 许可 | 包内声明 |
| --- | --- | --- | --- |
| [@playwright/test](https://github.com/microsoft/playwright) | 1.65.1 | Apache-2.0 | `LICENSE`、`NOTICE` |
| [esbuild](https://github.com/evanw/esbuild) | 0.28.2 | MIT | `LICENSE.md` |
| [markmap-common](https://github.com/markmap/markmap) | 0.18.9 | MIT | `LICENSE` |
| [markmap-lib](https://github.com/markmap/markmap) | 0.18.13 | MIT | `LICENSE` |
| [markmap-view](https://github.com/markmap/markmap) | 0.18.13 | MIT | `LICENSE` |
| [simple-mind-map](https://github.com/wanglin2/mind-map) | 0.14.0-fix.3 | MIT | `package.json` 的 `license` 字段 |

[导图构建脚本](scripts/build-studios.mjs) 将 Markmap 和 Simple Mind Map 的编辑器代码打入离线 HTML。它们在清单中属于开发依赖，分发编译产物时也要核对。当前安装的 `simple-mind-map` 包根目录未附独立许可文件，打包前应从对应上游版本核对并保留完整许可与版权声明。

## 宿主提供的组件

| 同级依赖 | 要求版本 | 许可 | 宿主安装包内声明 |
| --- | --- | --- | --- |
| [@deepseek-ai/dsh-llm](https://github.com/deepseek-ai/deepseek-harness) | 0.2.2-rc.5 | MIT | `LICENSE`、`package.json` |

[插件入口](src/host.mjs) 使用宿主的模型接口。[历史读取模块](src/history-format.mjs) 还从 DSH 环境加载会话格式转换、持久化及会话接口。网页客户端使用宿主的 React 和 React DOM。实际版本与声明请以宿主安装内容为准。

## 分发范围

当前按源码分发。若另行提供构建包、独立编辑器或预装环境，请逐项核对产物中实际包含的直接和传递依赖、图标、字体及其他资源，随包保留适用的许可全文、版权声明和 NOTICE 文件。升级依赖后请重新核对这份清单。
