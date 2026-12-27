<h1 align="center">DSH Secretary</h1>

<p align="center"><a href="README.md" lang="zh-CN">简体中文</a> · <strong>English</strong></p>

<p align="center"><strong>Turn your AI conversations into knowledge you can verify, reuse and share.</strong></p>

<p align="center">
  <a href="#with-importer">Setup</a> ·
  <a href="#example">Example</a> ·
  <a href="#usage">Costs&nbsp;&amp;&nbsp;privacy</a> ·
  <a href="#editing">Edit and export</a> ·
  <a href="#development">Dev</a>
</p>

**The longer an AI conversation gets, the harder it is to find the parts worth keeping.**

You might spend weeks or months in the same thread learning a new skill, taking on an unfamiliar task, or bringing a project from idea to launch. Somewhere in those hundreds of exchanges is the example that made a concept click, the steps you worked out by trial and error, or the reason you set an idea aside.

Months later, all you remember is “I know I asked about this.” The conversation is still on your computer, yet the quickest way to get an answer is often to start over and ask again.

DSH Secretary turns a conversation you value into **notes organized by topic and a mind map**. Follow a branch to the topic you need, read through your reasoning, and use a citation to check the original exchange. Add that example to your study guide, or turn the steps you figured out into a checklist for next time.

Imagine planning a weekend book club with an AI assistant. You’ve picked a book, invited readers and agreed on a schedule. As the second meeting approaches, you want to remember [why the group changed from a chapter a week to about 20 pages](#example) and find the reading reminder you drafted for next week.

![Weekend Book Club mind map with 8 topics and 16 Q&As under Getting started, Reading plan and Club meetings](docs/images/map.en.png)

[Full-size map](docs/images/map.en.png) · [Sample notes](#example) — Both screenshots show a fictional book club in the Secretary reader for [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness).

<a name="with-importer"></a>

## Get started

Secretary works with imported DSH v4 main sessions whose IDs begin with `imported-`. You can select a session from any workspace in the current DSH instance. Each notebook links to one session. Native DSH sessions and sessions awaiting migration are excluded.

For a first run, start Secretary with [DSH Session Importer](https://github.com/yanpeng051821/dsh-session-importer-plugin/blob/main/README.en.md). **Importing locally, linking a session and estimating the cost make no model calls. Once you confirm generation, DSH sends redacted material to the official Flash model and bills by usage.**

### 1. Start both plugins

Use Git, npm, Node.js `>=24.9.0` and DSH CLI `0.2.2-rc.5`. The commands below assume a macOS or Linux shell. Skip the global install if you already have that CLI version. Use a separate Node.js environment if you need to keep another DSH version.

```sh
npm install --global @deepseek-ai/dsh@0.2.2-rc.5
```

Keep the two repositories side by side. If you downloaded the source archives, use the directory names below and skip both `git clone` commands.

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

Switch between Chinese and English in **Settings → General → Language**. Both plugins follow DSH. Switching languages keeps your session text, notes, documents and edits in their original language.

Open the local URL printed in the terminal. Look for **Session Sync** and **Secretary** in the sidebar. The default port is `3091`. If it is busy, try `SECRETARY_PORT=3092 npm run dev:pair`. Press `Ctrl+C` to stop. **Keep the URL private. It contains an authentication token.**

The paired instance uses the `notes-pair` profile under `.runtime/pair-home` in the Secretary repository. Your regular DSH sessions and model credentials do not carry over automatically. Run `npm run dev:pair` from the same directory to return to this instance.

### 2. Create your first notebook

1. Go to **Session Sync → Local sessions**. Pick an agent, a project and a short session without sensitive material. Under **Save to**, select a workspace. On first use, you can choose **New workspace…** and enter the full path to an existing local directory. Choose **Keep history** to keep as much readable history as possible.
2. Confirm the import and click **Create notes**. For an existing import, search under **Secretary → New secretary** or choose **Create session notes** from the session menu.
3. For a linked session, choose **Open secretary**. For a new session, choose **Create and estimate cost**. Canceling at the estimate keeps the session linked. If you choose **Create only**, click **Create notes** later to see an estimate.
4. Configure the official Flash model in this DSH instance. Review the estimate, enter a spending limit and click **Confirm** to start. **A blank limit means unlimited spending.** Follow progress and estimated time remaining on the current page. Once the notebook is ready, open **Note details** for usage and warnings.

<a name="example"></a>

## Why did the club settle on 20 pages a week?

Follow **Reading plan → Weekly reading** on the map. The notes explain that one chapter was 6 pages long and the next was 50. Most members read 5 pages in a 10-minute trial. With 40 minutes available each week, 20 pages seemed manageable.

The group stopped on page 18, just as the main character left the station. Mentioning the scene in the weekly message gave readers with different editions a common stopping point. When the club picks a new book, the next host can repeat the reading trial and adjust the schedule.

![Weekly reading notes with the trial results, a stopping point and a message the host can reuse](docs/images/notes.en.png)

[Full-size notes](docs/images/notes.en.png)

**Notes, Map and Timeline show the same finished notebook.** Secretary reviews the entire draft before saving. A single chapter keeps its structure and gains a conclusion. For longer notebooks, Secretary brings related passages together under questions and answers.

- In **Notes**, read by topic. Click **Sources (2)** or **Related (3)** to inspect the supporting passages and the source conversation in a dialog. Close it to keep reading in place.
- In **Map**, expand a topic and select a question to read its full answer.
- In **Timeline**, each Q&A entry appears once, under the earliest date of its supporting records. Discussions spanning multiple days show an end date. Undated entries come last.

Search jumps to matching topics or answers. Enter `#` followed by a message number to find a citation.

**Have an older notebook without topics?** If the latest edition has at least two chapters and lacks a final review, choose **… → Organize existing notes**. Check the estimate and click **Confirm**. This usage-based review works from the saved, redacted draft alone and skips rereading the conversation.

<a name="usage"></a>

## Costs and privacy

Secretary uses the official Flash model through DSH (`deepseek-official` / `deepseek-flash`). **The estimate includes the final review.** Regular generation sends redacted conversation material. The review uses the entire redacted draft, excluding manual edits and attached files. Redaction can miss internal addresses, credentials or business information. Check that you have permission to send the material.

| Action | Cost and saved work |
| --- | --- |
| Incremental update | Secretary writes up new material, then reviews the whole notebook. A small addition to a long notebook can still incur a review charge. With no new content, it makes no model calls. |
| Pause and retry | Secretary sets aside part of the budget for pending requests and pauses if the remaining budget is too low. A revised limit includes money already spent on this run. Retries reuse completed steps. |
| Automatic updates | Enable these separately in **Note details**. **They incur usage charges without the manual spending limit.** Earlier permissions require renewed consent. |
| Start over | Secretary reads the source again and charges for a new run. Earlier editions remain available. A new session ID requires a separate link. |

You can leave the notebook page while DSH is running. If a review fails or pauses, the previous edition remains readable. The first edition appears after its review succeeds. Time and cost estimates are approximate. Check your provider's bill for actual charges.

<a name="editing"></a>

## Edit and export

- **Edit your notes.** Click the pencil to write Markdown in the current topic. Use the toolbar to add headings, bold text, quotes, lists, code and tables. Choose **Preview** to check the formatting. Press `⌘/Ctrl + S` to save locally across all three views. You can rename the notebook, groups, topics and Q&A headings. For single-chapter notes you can also edit the conclusion, section text and dates. The conversation and citations stay intact.
- **Find documents from the conversation.** Click **Documents** next to the pencil to see the count for this edition. Select a filename to read it. The library looks for complete Markdown documents in attachments, recorded file writes and assistant replies. A path mentioned in chat never triggers a file read. Use **Edit** to preview and save a local copy for this edition. The original project file stays intact.
- Click **Review changes** to compare added, changed, moved and removed passages. Incremental updates carry over edits when the content and evidence still match. Earlier editions remain accessible.
- From any view, open **…** and choose **Export Markdown** or **Export XMind**. Both formats include your saved changes to the finished notebook. Check the file before sharing.

<details>
<summary>Free canvas and local documents</summary>

Open **Map → Canvas** for an independent copy. Use **Layout & theme** to preview the direction of each tree, timeline or fishbone before choosing one. Click the icon next to a node or select the node and choose **Note** to read and edit longer passages in an expandable window. New canvases start with the outline of the finished notes. Each editor saves its own local copy. Changes leave the notebook intact and do not follow new editions automatically.

| Editor | Use it for | Export |
| --- | --- | --- |
| SimpleMindMap | Rearrange branches, add relationships and notes, change layouts and themes | SMM, XMind, Markdown, TXT, SVG, PNG, PDF |
| Markmap | Edit Markdown headings and text with a live map preview | Markdown, SVG, offline HTML with the map and full text |

Choose SMM to retain canvas styles. XMind import reads only the first sheet of modern XMind files. Export a backup if your draft exceeds 4 MB. **Open local draft** previews local Markdown, plain text, CSV and JSON files up to 1 MB each. For a Markdown file you open manually, you can edit and download a copy.

</details>

<a name="development"></a>

## Develop and test

The DSH plugin ID is `dsh-cognitive-secretary`. Use Node.js 24 and the DSH CLI version above. Keep the repository's `.npmrc` and development dependencies. The host provides `@deepseek-ai/dsh-llm`. Both map editors are bundled at build time.

```sh
npm ci
npm test
npm run build
```

Unit tests use synthetic data and need no model credentials. After building both repositories, run `node scripts/check-import-coverage.mjs ../dsh-session-importer-plugin` from the Secretary directory to check how much history each import mode retains.

<details>
<summary>Standalone development, storage and code layout</summary>

Use `npm run dev` in the foreground or `npm start` in the background. The background service looks for an available port starting at `3081`. Use `npm run status` and `npm stop` to manage it. Both use the `secretary-dev` profile under `.runtime/dsh-home`. For sessions imported in the paired instance, return to `npm run dev:pair`.

Local state defaults to `$DSH_HOME/cognitive-secretary`. The index supports DSH v4 JSONL and complete zstd frames, with a 32 MiB limit per decompressed record. Check the source if history was truncated or rewritten before regenerating. Rebuild and refresh after client changes. DSH caches the canvas and Markdown map editors. After rebuilding either editor, restart DSH before refreshing. Backend changes also require a restart.

Follow the data through [source reading](src/sources.mjs), the [history index](src/history-index.mjs), [job scheduling](src/session-notebooks.mjs), [writing and verification](src/session-notebook-engine.mjs), [chapter organization](src/session-notebook-directory.mjs) and [final review](src/notebook-synthesis.mjs). [Manual edits](src/session-notebook-edits.mjs) and [canvas copies](src/notebook-studios.mjs) are stored separately.

For older multi-source notebooks, choose the linked session in **Secretary settings**. See the [legacy data model](docs/MODELING.md). To test the old workspace, run `SECRETARY_TEST_MODE=1 node scripts/build.mjs --legacy-fixture` in an isolated checkout.

</details>

<details>
<summary>Run browser tests with Chrome</summary>

After building, run the standalone tests.

```sh
node tests/studio-simple-browser.mjs
node tests/studio-markmap-browser.mjs
node tests/notebook-review-browser.mjs
node tests/reader-synthesis-browser.mjs
node tests/reader-documents-browser.mjs
```

To test the complete interface, start an isolated instance with synthetic fixtures in one terminal.

```sh
SECRETARY_DEV_HOME="$PWD/.runtime/test-home" SECRETARY_TEST_MODE=1 SECRETARY_PORT=3093 npm run dev
```

In another terminal, run the first line, paste the test instance's full URL and press Enter. Then run the remaining commands. Keep your regular DSH instance separate.

```sh
read -rs SECRETARY_TEST_URL
export SECRETARY_TEST_URL
node tests/notebook-browser.mjs
node tests/hub-browser.mjs
node tests/session-menu-browser.mjs
unset SECRETARY_TEST_URL
```

</details>

## Support and license

Report bugs and suggest improvements in GitHub Issues. For now, only invited collaborators can open pull requests.

Use synthetic sessions in bug reports. Follow the [security policy](SECURITY.md) for private reports involving personal data or unexpected charges. The [contribution guide](CONTRIBUTING.md) explains how to submit changes.

Original code is licensed under [Apache-2.0](LICENSE). See the [third-party notices](THIRD_PARTY_NOTICES.md) for the host and dependencies.
