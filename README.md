<h1 align="center">DSH 秘书</h1>

<p align="center"><strong>简体中文</strong> · <a href="README.en.md" lang="en">English</a></p>

<p align="center"><strong>把你和 AI 的会话变成可查证、可复用的知识资产。</strong></p>

<p align="center">
  <a href="#with-importer">快速开始</a> ·
  <a href="#example">示例</a> ·
  <a href="#usage">费用与隐私</a> ·
  <a href="#editing">编辑与导出</a> ·
  <a href="#development">开发</a>
</p>

**一条会话用得越久，里面值得留下的东西越多，也越难找。**

学一门新技术、接手一项陌生的工作，或是把一个项目从想法做到上线，我们常常会在同一条 AI 会话里聊上几周，甚至几个月。那个让你一下子想明白的例子、第一次上手时摸索出的步骤、当初放弃某个方案的理由，都散落在几百轮对话里。

时间一长，你只记得「这个问题我问过」。记录还在磁盘上，真要用的时候，最快的办法竟然是从头再问一遍。

DSH 秘书把你想留住的会话整理成**专题笔记和思维导图**。沿着导图找到主题，翻开笔记重温当时的思路，点开引用就能核对原话。你可以把当初帮你弄懂概念的例子编进复习提纲，也可以把反复试出来的步骤写成下次能直接用的操作清单。

假设你和 AI 一起筹办一场周末读书会。选书、招募、安排进度，前后聊了好几轮。临近第二次聚会，你想知道[为什么把每周一章改成每周约 20 页](#example)，还想找回上次拟好的共读通知。

![周末读书会思维导图，按选书与招募、共读计划、现场与会后分为 8 个专题，共 16 条问答](docs/images/map.png)

[查看导图原图](docs/images/map.png) · [查看笔记示例](#example)　两张截图均用 [DeepSeek Harness（DSH）](https://github.com/deepseek-ai/deepseek-harness) 秘书插件的阅读器展示虚构的读书会示例。

<a name="with-importer"></a>

## 快速开始

秘书读取当前 DSH 实例各工作区中已导入的 v4 主会话（ID 以 `imported-` 开头）。每个秘书关联一条会话。原生新会话和待迁移的会话不会出现在列表中。

第一次使用，建议和 [DSH 会话同步](https://github.com/yanpeng051821/dsh-session-importer-plugin) 一起启动。**本机导入、关联和费用预估都不会调用模型。确认整理后，DSH 会将脱敏材料发给官方 Flash，按用量计费。**

### 1. 启动两个插件

准备 Git、npm、Node.js `>=24.9.0` 和 DSH CLI `0.2.2-rc.5`。以下命令适用于 macOS 和 Linux。已有对应版本时跳过全局安装。若需保留其他版本的 DSH，请使用独立的 Node.js 环境。

```sh
npm install --global @deepseek-ai/dsh@0.2.2-rc.5
```

将两个仓库放在同一父目录下。已下载源码时跳过两行 `git clone`，保留以下目录名。

```sh
git clone https://github.com/yanpeng051821/dsh-session-importer-plugin.git
git clone https://github.com/yanpeng051821/dsh-secretary-plugin.git
cd dsh-session-importer-plugin
npm ci
npm run build
cd ../dsh-secretary-plugin
npm ci
npm run build
npm run dev:pair
```

打开终端打印的本机链接。侧栏应同时出现「会话同步」和「秘书」。默认端口为 `3091`，占用时可执行 `SECRETARY_PORT=3092 npm run dev:pair`。按 `Ctrl+C` 停止。**启动链接包含认证令牌，请勿分享。**

在 DSH 的「设置 → 通用 → 语言」中切换中文或英文，两个插件会跟随切换。会话、笔记、文档和正在编辑的内容保留原文。

联合实例使用秘书仓库的 `.runtime/pair-home` 和 `notes-pair` 配置。它不会自动带入日常 DSH 的会话或模型凭证。下次从秘书目录运行 `npm run dev:pair` 即可回到这里。

### 2. 整理一条会话

1. 打开「会话同步 → 本机会话」，选择 Agent 和项目，挑一条不含敏感信息的短会话。在「保存位置」选择工作区。首次使用可选「新建工作区…」并填写本机已有目录的完整路径。选「保留历史」以便秘书读取可用的完整记录。
2. 确认导入，点击「用秘书整理」。已经导入的会话也可以在「秘书 → 创建秘书」中搜索，或从会话菜单选择「整理为笔记」。
3. 已关联的会话可点「打开已有秘书」。新会话点「创建并预估费用」查看价格区间。取消预估后，已创建的关联仍会保留。如果先选「仅创建」，以后可点「开始整理」查看预估。
4. 在当前 DSH 实例中配置官方 Flash，核对预计费用并填写预算上限，再点「确认整理」。**留空表示不设上限。** 首次整理时，当前页面会显示进度和预计剩余时间。完成后，打开「整理详情」查看用量和注意事项。

<a name="example"></a>

## 为什么改成每周读 20 页？

沿着导图里的「共读计划」打开「每周阅读量」，就能看到当时的考虑。一章短的只有 6 页，长的却有 50 页。大家试读了 10 分钟，大多读了 5 页。按每周能抽出的 40 分钟算，读 20 页比较合适。

实际停在哪里，还得看故事讲到哪儿。这次读到第 18 页，主人公刚好离开车站。把这个情节写进通知，拿着不同版本的书也能读到同一处。下次换书，组织者照着笔记再试读一次，就能定出新进度。

![周末读书会的每周阅读量笔记，展示试读结果、选择停读位置的理由和可复用的共读通知](docs/images/notes.png)

[查看笔记原图](docs/images/notes.png)

**笔记、导图和时间线共用同一份成稿。** 秘书在保存前自动核对全文，单章笔记保留原有结构并提炼结论。多章笔记把分散在不同章节的讨论合并成问答。

- 在「笔记」里按专题阅读。点「依据 2 节」或「关联 3 节」，可以在弹窗中查阅对应小节和原会话。关闭弹窗后继续阅读。
- 在「导图」里从方向展开专题，点问题就能读到完整回答。
- 在「时间线」里，每条问答只出现一次。按关联记录中最早的日期排列，跨日讨论标出结束日期，日期不详的排在最后。

搜索可以直接定位到专题或问答。输入 `#编号` 可以查找对应的会话引用。

**旧笔记还没有专题目录？** 如果最新版有至少两章且尚未做过全文核对，打开「… → 整理已有笔记」，查看预估费用后点「确认整理」。秘书只会发送脱敏后的笔记原稿，按用量计费，无需重读原会话。

<a name="usage"></a>

## 费用与隐私

秘书通过 DSH 调用官方 Flash（`deepseek-official` / `deepseek-flash`）。**整理预估费用已包含最后的全文核对。** 常规整理会发送脱敏后的对话材料，全文核对使用脱敏后的整份笔记原稿，排除手工修改和附件文件。自动脱敏可能遗漏内部地址、凭据或业务信息，请先确认有权发送这些内容。

| 操作 | 费用和保存方式 |
| --- | --- |
| 增量更新 | 先整理关联会话的新内容，再核对整份笔记。长笔记即使只增加几句话也会产生全文核对费用。没有新增内容时不调用模型。 |
| 暂停与重试 | 系统会为尚未完成的请求预留部分预算，预算不足时会暂停。「调整预算」填写的上限包含本次已用金额。重试复用已完成的步骤。 |
| 自动更新 | 需要在「整理详情」中单独授权。**自动更新按量计费，不沿用手动预算上限。** 升级前的旧授权需重新确认。 |
| 从头整理 | 重新读取会话并计费，保留历史版本。重新导入成另一条会话时需要另行关联。 |

保持 DSH 运行即可离开笔记页。核对失败或中途暂停时，上一版仍可阅读。首次整理要等全文核对完成才有成稿。时间与费用均为估算，实际费用以服务商账单为准。

<a name="editing"></a>

## 编辑与导出

- **编辑笔记**。点右上角的铅笔，在当前专题里直接写 Markdown。可以用工具栏添加小标题、加粗、引用、列表、代码和表格，点「预览」检查排版。按 `⌘/Ctrl + S` 保存到本机，笔记、导图和时间线会同步更新。也可以修改笔记标题、方向、专题和问答标题。单章笔记支持编辑结论、小节正文和日期。原会话和引用保留不变。
- **找回会话里的文档**。点铅笔旁的「文档库」查看本版文档总数，点文件名阅读。文档库从会话中识别带完整正文的 Markdown 附件、写入记录和回复中的文稿。只提到路径的文件不会被读取。点「编辑」可预览并保存这版笔记的本机副本，项目原文件保持不变。
- **查看更新**可对照新增、调整、移动或移除的引用内容。增量更新仅继承仍能匹配内容与依据的修改，旧版本可随时查阅。
- **导出**时，在任一视图打开「…」，选择「导出 Markdown」或「导出 XMind」。两种格式均使用包含已保存修改的成稿。分享前请检查文件内容。

<details>
<summary>自由画布与本机文稿</summary>

从「导图 → 自由画布」打开独立副本。在「布局与主题」里先看缩略图，再选择树形、时间轴或鱼骨图的分支方向。点节点旁的备注图标，或选中节点再点「备注」，可在大窗口里阅读和修改内容。新画布沿用最终笔记的目录结构。两种编辑器分别保存到本机，修改不会覆盖笔记，也不会自动同步到下一版。

| 编辑器 | 适用场景 | 导出 |
| --- | --- | --- |
| SimpleMindMap | 拖动分支、添加关系和备注、调整布局与主题 | SMM、XMind、Markdown、TXT、SVG、PNG、PDF |
| Markmap | 编辑 Markdown 标题和正文，实时预览层级 | Markdown、SVG、含导图和全文的离线网页 |

保留画布样式优先选 SMM。导入现代 XMind 文件只读取第一张画布，编辑稿超过 4 MB 时请先导出副本。「打开本机文稿」可预览 1 MB 以内的 Markdown、纯文本、CSV 和 JSON。手动打开的 Markdown 文稿也可编辑并下载副本。

</details>

<a name="development"></a>

## 开发与测试

插件标识为 `dsh-cognitive-secretary`。使用 Node.js 24 和上文指定的 DSH CLI。保留仓库的 `.npmrc` 和开发依赖。宿主提供 `@deepseek-ai/dsh-llm`，构建时需要两种导图编辑器。

```sh
npm ci
npm test
npm run build
```

单元测试使用合成数据，无需模型凭证。两个仓库都完成构建后，在秘书目录运行 `node scripts/check-import-coverage.mjs ../dsh-session-importer-plugin`，检查两种导入模式各自保留的会话范围。

<details>
<summary>单插件开发、数据目录与代码入口</summary>

`npm run dev` 在前台运行。`npm start` 在后台启动，默认从端口 `3081` 开始寻找空闲端口。用 `npm run status` 查看状态，`npm stop` 停止。两者使用 `.runtime/dsh-home` 和 `secretary-dev` 配置。要查看联合实例导入的会话，请继续用 `npm run dev:pair`。

运行数据默认保存在 `$DSH_HOME/cognitive-secretary`。本地索引支持 DSH v4 JSONL 与完整 zstd 帧，单条解压记录上限为 32 MiB。历史被截断或改写后，需要核对来源再重新整理。修改前端后请重新构建并刷新页面。若改动涉及自由画布或 Markdown 导图编辑器，请在构建后重启 DSH 再刷新，以清除宿主缓存。修改后端也需要重启 DSH。

从[来源读取](src/sources.mjs)、[会话索引](src/history-index.mjs)和[任务调度](src/session-notebooks.mjs)追踪数据流。处理流程包括[写作与复核](src/session-notebook-engine.mjs)、[目录整理](src/session-notebook-directory.mjs)和[最终审视](src/notebook-synthesis.mjs)。[手工修改](src/session-notebook-edits.mjs)与[画布副本](src/notebook-studios.mjs)单独保存。

旧版多来源秘书可在「秘书设置」中选择关联会话。参考[历史建模约定](docs/MODELING.md)。旧工作区仅供回归测试，在隔离副本中运行 `SECRETARY_TEST_MODE=1 node scripts/build.mjs --legacy-fixture`。

</details>

<details>
<summary>运行 Chrome 浏览器测试</summary>

构建后可以直接运行下列测试。

```sh
node tests/studio-simple-browser.mjs
node tests/studio-markmap-browser.mjs
node tests/notebook-review-browser.mjs
node tests/reader-synthesis-browser.mjs
node tests/reader-documents-browser.mjs
```

验证完整界面时，在第一个终端启动隔离的合成测试实例。

```sh
SECRETARY_DEV_HOME="$PWD/.runtime/test-home" SECRETARY_TEST_MODE=1 SECRETARY_PORT=3093 npm run dev
```

在第二个终端执行第一行，粘贴测试实例的完整认证地址并回车，再运行其余命令。不要使用日常实例。

```sh
read -rs SECRETARY_TEST_URL
export SECRETARY_TEST_URL
node tests/notebook-browser.mjs
node tests/hub-browser.mjs
node tests/session-menu-browser.mjs
unset SECRETARY_TEST_URL
```

</details>

## 支持与许可

欢迎通过 GitHub Issues 报告问题或提出建议。项目初期仅接受受邀协作者的拉取请求（PR）。

请用虚构会话复现问题。涉及隐私或意外扣费时，请按[安全说明](SECURITY.md)私下反馈。协作流程见[贡献指南](CONTRIBUTING.md)。

原创代码采用 [Apache-2.0](LICENSE) 许可。宿主和依赖的许可见[第三方声明](THIRD_PARTY_NOTICES.md)。
