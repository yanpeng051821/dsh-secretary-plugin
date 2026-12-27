// Run against a separate SECRETARY_TEST_MODE=1 development DSH with SECRETARY_TEST_URL.
// Session creation, source evidence, the actual reader and both encoders are real.
// Synthetic notebook editions are supplied at the HTTP boundary and exported by the
// real encoder. All processing requests stay in the page.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';
import { DatabaseSync } from 'node:sqlite';
import { listNotebookPapers, saveNotebookPaper } from '../src/notebook-paper-store.mjs';
import { SessionNotebooks } from '../src/session-notebooks.mjs';
import JSZip from 'jszip';
import { seedSession } from './browser-source-fixture.mjs';
import { exportNotebook } from '../src/session-notebook-export.mjs';

const start = process.env.SECRETARY_TEST_URL;
assert.ok(start, '需要指定 SECRETARY_TEST_URL 和独立的合成测试实例');
const target = new URL(start);
assert.ok(target.hostname === '127.0.0.1' && target.port && !['3081', '3083', '3084', '3091', '55551'].includes(target.port),
  '仅可连接本机隔离测试端口');
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const marker = '</script><script>window.__badNotebook=1</script><img data-probe src="/unsafe" onerror="window.__badNotebook=2">';
const title = '新旧实例并行测试';
const oldTitle = '早期方案';
const first = { id: 101, at: 1, day: '2026-10-01', title: '原实例继续观察',
  body: '为保留对照，旧实例继续运行，尚未结束验收。', refs: [1],
  facts: [{ day: '2026-10-01', body: '原有参数暂不改动', refs: [1] }] };
const second = { id: 201, at: 2, day: '2026-10-02', title: '新实例单独准备',
  body: '新实例独立准备，目标消息大小改为 1k。没有启动记录。', refs: [2],
  facts: [{ day: '2026-10-02', body: '校验样本文本 ' + marker, refs: [2] }] };

function edition(batch, name = title) {
  const current = batch > 1;
  const main = [{ title: '原实例', parts: [{ title: '观测范围', ids: [first.id] }] }];
  if (current) main.push({ title: '新实例', parts: [{ title: '准备工作', ids: [second.id] }] });
  return {
    title: name, batch, main, until: current ? second.day : first.day, support: [], history: [],
    lead: current ? '旧实例保留，新实例尚未启动。' : '继续观察原实例。', warnings: [],
    items: current ? { [first.id]: first, [second.id]: second } : { [first.id]: first },
    docFiles: [{ name: '观察记录.md', ids: [first.id], text: '# 观察记录\n\n样本未完成验收。\n\n' + marker }],
  };
}

const topic = '并行验收';
const question = '新旧实例分别进展如何？';
const conclusion = '旧实例继续运行，尚未结束验收。新实例独立准备，没有启动记录。';
function notebookRoutes(source, errors) {
  const timestamp = Date.UTC(2026, 9, 2, 11);
  const editions = [{ series: 'current', created: timestamp }, { series: 'early', created: timestamp - 86400000 }];
  const batches = { current: [edition(1), edition(2)], early: [edition(1, oldTitle)] };
  // An early single-section snapshot can repeat its title at every directory level.
  batches.early[0].main = [{ title: first.title, parts: [{ title: first.title, ids: [first.id] }] }];
  batches.current[1].warnings = ['有 2 段缺少时间记录，已沿用原会话顺序。', '新实例的运行状态仍需核对。'];
  const db = new DatabaseSync(':memory:');
  const calls = [];
  // Feed only synthetic rows to the real notebook job and its validation path.
  const context = { llm: { async *stream(request) {
    const data = JSON.parse(request.messages[0].content[0].text);
    calls.push(data);
    const response = data.chapters
      ? { groups: [{ title: '实例管理', topics: [{ title: topic, questions: [question] }] }] }
      : { answer: conclusion, refs: [1, 2] };
    yield { type: 'text-delta', text: JSON.stringify(response) };
    yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 50 } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  } } };
  const books = new SessionNotebooks({db,read:()=>({sources:{[source.id]:source}})}, null, context);
  for(const [key,docs] of Object.entries(batches).reverse()) for(const doc of docs)books.record(source.id,key,doc);
  const exports = [], actions = [];
  const status = { rev: books.status(source.id).rev, updated: timestamp, follow: false,
    summary: { title, size: 2, batch: 2, roots: 2, sample: false, warnings: 2 },
    job: { stage: 'published', running: false, message: '笔记与导图已保存', calls: 2164, tokens: 7805623,
      cost: { spent: 10.79 }, reused: 2020,
      meter: { calls: 2164, input: 5010000, cached: 2000000, output: 795623, reported: 10.79 } } };
  const savedJob = status.job;
  let secretaryId, published = false;
  // Keep the real DSH catalogue. Attach the synthetic edition only to this run's new workspace.
  const catalogue = async route => {
    const response = await route.fetch();
    const list = await response.json();
    const live = books.status(source.id);
    const json = list.map(entry => published && entry.id === secretaryId ?
      { ...entry, notebook: live.summary, notebookAt: live.updated } : entry);
    await route.fulfill({ response, json });
  };
  const handle = async route => {
    try {
      const req = route.request();
      const { pathname, searchParams: q } = new URL(req.url());
      const path = pathname.split('/').at(-1);
      const body = req.method() === 'POST' ? req.postDataJSON() : null;
      assert.equal(body ? body.sourceId : q.get('sourceId'), source.id);
      assert.ok(q.get('secretaryId'));
      secretaryId ??= q.get('secretaryId');
      assert.equal(q.get('secretaryId'), secretaryId);
      if (path === 'notebook-estimate') {
        assert.equal(req.method(), 'POST');
        assert.equal(body.authorized, undefined);
        if (body.mode === 'synthesis') {
          assert.ok(published);
          assert.equal(body.rev, status.rev);
          return route.fulfill({ json: await books.estimate(body) });
        }
        assert.equal(body.mode, published && !body.restart ? 'incremental' : 'full');
        const retry = !body.restart && status.job.stage === 'paused';
        return route.fulfill({ json: { segments: 3, low: 0.2, high: 0.45,
          spent: retry ? 0.12 : 0, limitedTo: retry ? 0.35 : null } });
      }
      if (!published) {
        assert.equal(path, 'notebook-status', '创建秘书或取消确认不得自动启动模型');
        return route.fulfill({ json: { rev: 0, follow: false, job: null } });
      }
      const series = q.get('series') || 'current';
      assert.ok(Object.hasOwn(batches, series));
      if (path === 'notebook') {
        assert.equal(req.method(), 'GET');
        return route.fulfill({ json: { editions, series, sample: false,
          book: { name: source.title, topic: source.title, batches: books.read(source.id,series).book.batches } } });
      }
      if (path === 'notebook-documents') {
        assert.equal(req.method(), 'GET');
        return route.fulfill({json:await listNotebookPapers(books,{sourceId:source.id,series,batch:Number(q.get('batch'))})});
      }
      if (path === 'notebook-document-save') {
        assert.equal(req.method(), 'POST');
        return route.fulfill({json:await saveNotebookPaper(books,body)});
      }
      if (path === 'notebook-edit') {
        assert.equal(req.method(), 'POST');
        return route.fulfill({json:books.edit(body)});
      }
      if (path === 'notebook-export') {
        assert.equal(req.method(), 'GET');
        assert.ok(q.has('batch'));
        const batch = Number(q.get('batch')), format = q.get('format');
        const bytes = await exportNotebook(books.read(source.id,series).book.batches[batch], format, q.get('scope') ?? undefined);
        exports.push({ series, batch, format });
        return route.fulfill({ body: bytes, contentType: format === 'md' ? 'text/markdown' : 'application/octet-stream' });
      }
      if (path === 'notebook-status') {
        assert.equal(req.method(), 'GET');
        const live = books.status(source.id);
        if (live.job?.mode === 'synthesis') return route.fulfill({ json: live });
      } else {
        assert.equal(req.method(), 'POST');
        actions.push(path);
        switch (path) {
          case 'notebook-start':
            if (body.mode === 'synthesis') {
              assert.equal(body.authorized, true);
              assert.equal(body.budgetYuan, 2);
              return route.fulfill({ json: books.start(body) });
            }
            assert.equal(body.mode, 'incremental');
            assert.equal(body.authorized, true);
            assert.equal(body.budgetYuan, status.job.stage === 'paused' ? null : 0.35);
            status.job = status.job.stage === 'paused'
              ? { ...status.job, running: false, stage: 'unchanged', message: '会话没有新内容', reused: 2, budgetYuan: null }
              : { ...status.job, mode: body.mode, running: true, stage: 'review', message: '核实本批的结论', done: 1, total: 3,
                  meter: null, budgetYuan: body.budgetYuan, cost: { spent: 0.12, low: 0.2, high: 0.45, approximate: true } };
            break;
          case 'notebook-pause':
            assert.equal(status.job.running, true);
            status.job = { ...status.job, stage: 'paused', running: false, message: '已暂停' };
            break;
          case 'notebook-follow':
            assert.equal(typeof body.enabled, 'boolean');
            status.follow = body.enabled;
            break;
          default: assert.fail('意外的笔记请求 ' + path);
        }
      }
      return route.fulfill({ json: status });
    } catch (error) {
      errors.push(error.message);
      return route.abort();
    }
  };
  return { handle, catalogue, exports, actions, calls, publish: () => { published = true; },
    restoreSaved() { status.job = savedJob; },
    failUpdate() {
      status.job = { ...status.job, stage:'error', running:false, failedStage:'read', message:'更新失败，已保留上一版笔记。' };
    } };
}

async function more(page) {
  await page.locator('.nb-more summary').click();
}

async function checkEditing(page, reader) {
  const views = page.getByRole('group', { name:'阅读方式' });
  await button(page, '编辑').click();
  const body=reader.getByLabel('小节正文').first();
  await body.fill('人工修改。' + marker);
  await expect(button(reader, '整理详情')).toBeHidden();
  await button(views, '时间线').click();
  await expect(reader.getByLabel('小节正文').first()).toHaveValue('人工修改。' + marker);
  await reader.getByLabel('小节标题').first().fill('已更新的第一节');
  await reader.getByLabel('日期',{exact:true}).first().fill('2026-10-04');
  await button(page, '保存').click();
  await expect(reader.locator('.line summary')).toHaveText([second.title,'已更新的第一节']);
  await button(views,'导图').click();
  await button(reader,'展开全部').click();
  await reader.locator('.node.entry').filter({hasText:'已更新的第一节'}).click();
  await button(page,'编辑').click();
  await reader.getByLabel('小节标题').fill('导图改名');
  await reader.getByLabel('小节正文').press('Control+s');
  await expect(reader.locator('#detail h2')).toHaveText('导图改名');
  await expect(reader.locator('[data-probe]')).toHaveCount(0);
  await button(views,'笔记').click();
  await expect(reader.locator('article')).toContainText('导图改名');
  await button(page,'编辑').click();
  await reader.getByLabel('笔记标题').fill('未保存标题');
  await button(page,'取消').click();
  await button(page,'放弃修改').click();
  await expect(reader.locator('article h1')).toHaveText(title);
  await button(page,'编辑').click();
  const renamed='校订后的笔记';
  await reader.getByLabel('笔记标题').fill(renamed);
  await button(page,'保存').click();
  await expect(reader.locator('article h1')).toHaveText(renamed);
  const markdown=(await download(page,'md',renamed)).toString('utf8');
  assert.ok(markdown.includes(renamed) && markdown.includes('导图改名'));
  await more(page);
  await button(page,'恢复本版原稿').click();
  await button(page,'恢复原稿').click();
  await expect(reader.locator('article')).not.toContainText('导图改名');
  await expect(reader.locator('article')).toContainText(first.body);
}

async function download(page, format, fileTitle=title) {
  await more(page);
  const event = page.waitForEvent('download');
  await button(page, format === 'md' ? '导出 Markdown' : '导出 XMind').click();
  const file = await event;
  assert.equal(file.suggestedFilename(), fileTitle + '.' + format);
  const bytes = await readFile(await file.path());
  await file.delete();
  return bytes;
}

async function create(page, source, fixtures) {
  await button(page, '创建秘书').click();
  const dialog = page.getByRole('dialog', { name: '创建秘书' });
  const name = '并行测试记录 · ' + new Date().toISOString().slice(11, 23);
  await dialog.getByLabel('搜索可关联会话').fill(source.id);
  await dialog.locator('input[name="primary-session"][value="' + source.id + '"]').check();
  await expect(dialog.getByLabel('秘书名称', { exact: true })).toHaveValue(source.title);
  await dialog.getByLabel('秘书名称', { exact: true }).fill(name);
  await expect(button(dialog, '更多选项')).toHaveCount(0);
  await expect(button(dialog, '对象建模')).toHaveCount(0);
  await expect(dialog.getByLabel('Agent 模型', { exact: true })).toBeHidden();
  await button(dialog, '仅创建').click();
  await button(page, '开始整理').click();
  const consent = page.getByRole('dialog', { name: '整理会话' });
  await expect(consent).toContainText('官方 Flash');
  await expect(consent).toContainText('¥0.20 – ¥0.45');
  await expect(consent.getByLabel('本次预算上限（元）')).toHaveValue('');
  await button(consent, '取消').click();
  await expect(button(page, '开始整理')).toBeVisible();
  assert.deepEqual(fixtures.actions, []);
  fixtures.publish();
  await button(page, '返回秘书列表').click();
  const open = button(page, '进入 ' + name);
  await expect(open).toContainText(title);
  await page.getByLabel('搜索秘书').fill(title);
  await expect(open).toBeVisible();
  await open.click();
}

async function checkReader(page, reader) {
  await expect(reader.locator('article h1')).toHaveText(title);
  await expect(reader.locator('article .lead')).toContainText('新实例尚未启动');
  await expect(reader.locator('article section')).toHaveCount(2);
  const firstEntry = reader.locator('article section').filter({ hasText: first.title });
  await firstEntry.locator('details.facts summary').click();
  await expect(firstEntry.locator('details.facts li')).toContainText('原有参数暂不改动');
  await firstEntry.locator('details.source summary').click();
  await button(firstEntry.locator('details.source'), '#1').click();
  const proof = page.getByRole('dialog', { name: /来源证据.*#0/ });
  await expect(proof).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(proof).toBeHidden();
  await firstEntry.locator('.attachment').click();
  const papers = reader.locator('#papers');
  await expect(papers).toContainText('样本未完成验收');
  await expect(papers.locator('[data-probe]')).toHaveCount(0);
  await button(papers, '关闭文稿').click();

  const tools=page.locator('.nb-document [data-tooltip]');
  await expect(tools).toHaveCount(4);
  for (const [i,name] of ['编辑','文档库','搜索笔记','更多功能'].entries()) {
    const tool=tools.nth(i);
    await expect(tool).toHaveAttribute('aria-label',name);
    await expect(tool).toHaveText('');
    await expect(tool).toHaveCSS('border-top-width','0px');
    await tool.hover();
    assert.equal(await tool.evaluate(el=>getComputedStyle(el,'::after').content),JSON.stringify(name));
  }
  await button(page,'文档库').click();
  await expect(papers.locator('#fileTitle')).toHaveText('文档库 · 1 份');
  await button(papers,'观察记录.md').click();
  await button(papers,'编辑文稿').click();
  const text=papers.getByRole('textbox',{name:'文稿正文'});
  await text.fill('# 观察记录\n\n**单独保存的修改**');
  await button(papers,'预览文稿').click();
  await expect(papers.locator('strong')).toHaveText('单独保存的修改');
  await button(papers,'保存副本').click();
  await expect(button(papers,'编辑文稿')).toBeVisible();
  await button(papers,'关闭文稿').click();
  await expect(button(page,'文档库')).toBeFocused();
  await firstEntry.locator('.attachment').click();
  await expect(papers.locator('strong')).toHaveText('单独保存的修改');
  await button(papers,'关闭文稿').click();

  const views = page.getByRole('group', { name: '阅读方式' });
  await button(views, '导图').click();
  await expect(reader.locator('.node.root')).toContainText(title);
  await button(reader, '收起全部').click();
  await expect(reader.locator('.node.trunk')).toHaveCount(2);
  await expect(reader.locator('.node.entry')).toHaveCount(0);
  await button(reader, '展开全部').click();
  await expect(reader.locator('.node.entry')).toHaveCount(2);
  await reader.locator('.node.entry').filter({ hasText: first.title }).click();
  const detail = reader.getByRole('complementary', { name: '小节详情' });
  await expect(detail.locator('h2')).toHaveText(first.title);
  await button(detail, '加宽阅读区').click();
  await expect(button(detail, '还原阅读宽度')).toHaveAttribute('aria-pressed', 'true');
  await button(detail, '下一条').click();
  await expect(detail.locator('h2')).toHaveText(second.title);
  await detail.locator('details.facts summary').click();
  await expect(detail.locator('details.facts')).toContainText('校验样本文本');
  await expect(reader.locator('[data-probe]')).toHaveCount(0);
  assert.equal(await reader.locator('body').evaluate(() => window.__badNotebook), undefined);
  await button(detail, '看前后讨论').click();
  await expect(button(views, '时间线')).toHaveAttribute('aria-pressed', 'true');
  await expect(reader.locator('.line summary')).toHaveText([first.title, second.title]);
  await expect(reader.locator('details[open]')).toContainText(second.body);
  await button(reader, '转到笔记').click();
  await expect(button(views, '笔记')).toHaveAttribute('aria-pressed', 'true');
  await button(page, '搜索笔记').click();
  await reader.getByRole('searchbox').fill('原有参数');
  await reader.locator('#matches button').filter({ hasText: '原有参数' }).click();
  await expect(detail.locator('h2')).toHaveText(first.title);
  await expect(detail.locator('.facts li')).toBeVisible();
  await button(detail, '关闭详情').click();
  await button(views, '笔记').click();
}

async function checkVersions(page, reader, fixtures) {
  const select = reader.getByLabel('选择整理版本');
  await expect(select).toHaveValue('1');
  await button(page, '查看更新').click();
  const review=reader.locator('#review');
  await button(review, '版本对照').click();
  await expect(reader.locator('#list')).toContainText(second.title);
  await button(reader.locator('#list'), '关闭').click();
  await expect(review.locator('.review-head')).toContainText('新增');
  await expect(review.locator('nav[aria-label=更新内容]')).toHaveCount(0);
  await expect(review.locator('h3')).toHaveText(second.title);
  await expect(review).not.toContainText(first.title);
  await expect(button(review, '标为已核对')).toHaveCount(0);
  await button(review, '关闭更新').click();
  await button(page, '查看更新').click();
  await expect(review.locator('h3')).toHaveText(second.title);
  await button(review,'修改').click();
  await review.getByLabel('小节正文').fill('待保存的修订');
  await button(review,'保存修改').click();
  await expect(review.locator('.review-prose')).toContainText('待保存的修订');
  await button(review,'关闭更新').click();
  await expect(reader.locator('article')).toContainText('待保存的修订');
  await more(page);await button(page,'恢复本版原稿').click();await button(page,'恢复原稿').click();
  await expect(reader.locator('article')).not.toContainText('待保存的修订');
  await select.selectOption('0');
  await expect(button(page, '查看更新')).toHaveCount(0);
  await expect(reader.locator('article')).not.toContainText(second.title);
  await expect(reader.locator('article')).toContainText(first.body);
  const markdown = (await download(page, 'md')).toString('utf8');
  assert.ok(markdown.includes(first.title) && !markdown.includes(second.title));
  await select.selectOption('1');
  await expect(select).toHaveValue('1');
  const archive = await JSZip.loadAsync(await download(page, 'xmind'));
  const [sheet] = JSON.parse(await archive.file('content.json').async('string'));
  assert.equal(sheet.rootTopic.title, title);
  assert.ok(JSON.stringify(sheet).includes(second.title));
  assert.deepEqual(fixtures.exports, [
    { series: 'current', batch: 0, format: 'md' }, { series: 'current', batch: 1, format: 'xmind' },
  ]);
  await more(page);
  await page.getByLabel('全量整理版本').selectOption('early');
  await expect(reader.locator('article h1')).toHaveText(oldTitle);
  await expect(reader.locator('article')).toContainText(first.body);
  const visible = await reader.locator('article').innerText();
  assert.ok(visible.split(first.title).length <= 2, '单节正文不应重复显示同名主线、章节及小节');
  await expect(select).toBeHidden();
  await expect(button(reader, '整理详情')).toBeVisible();
  await more(page);
  await button(page, '回到当前版').click();
  await expect(reader.locator('article h1')).toHaveText(title);
  await expect(select).toHaveValue('1');
}

async function checkInfo(page, reader, fixtures) {
  const info = button(reader, '整理详情');
  const dialog = page.getByRole('dialog', { name: '整理详情' });
  const frame = page.locator('iframe.nb-reader');
  await expect(info).toBeVisible();
  await expect(page.locator('.nb-panel,.nb-state')).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  const position = await info.evaluate(el => el.getBoundingClientRect().right <= el.nextElementSibling.getBoundingClientRect().left);
  assert.ok(position, '整理详情应位于章节统计左侧');
  if (process.env.SECRETARY_SHOTS) await frame.locator('..').screenshot({path: process.env.SECRETARY_SHOTS + '/info-entry.png'});
  const origin = await frame.boundingBox();
  await info.press('Enter');
  const heading = dialog.getByRole('heading', { name:'整理详情', exact:true });
  await expect(heading).toBeVisible();
  await expect(dialog.locator('header').getByRole('status')).toHaveText('已保存');
  await expect(dialog.getByTitle('笔记与导图已保存')).toBeVisible();
  await expect(dialog.locator('.nb-info > *')).toHaveCount(2);
  const values = ['模型', 'DSH 官方 Flash', '请求次数', '2,164', 'Token 总量', '7,805,623', '复用次数', '2,020',
    '已用约 ¥10.79', '本次预算不限', '5,010,000', '2,000,000', '795,623', '按 Flash 分时价格估算，实际扣费以官方账单为准。'];
  for (const text of values) await expect(dialog.getByText(text, {exact:true})).toBeVisible();
  await expect(dialog.getByText(/¥10\.79/)).toHaveCount(1);
  await expect(dialog.locator('.nb-warnings li')).toHaveCount(2);
  const usage = dialog.locator('.nb-cost-details summary');
  const warnings = dialog.locator('.nb-warnings summary');
  await expect(usage).toHaveText('用量明细');
  await expect(warnings).toContainText('注意事项');
  await expect(warnings.locator('span')).toHaveText('2 条');
  const edge = (await heading.boundingBox()).x;
  for (const row of [usage,warnings]) {
    const label = await row.boundingBox(), icon = await row.locator('svg').boundingBox();
    assert.ok(Math.abs(label.x-edge)<1 && Math.abs(icon.x+icon.width-label.x-label.width)<1,
      '各组标题和主标题左对齐，展开箭头在右侧');
  }
  if (process.env.SECRETARY_SHOTS) await dialog.screenshot({path: process.env.SECRETARY_SHOTS + '/info-default.png'});
  await usage.press('Enter');
  for (const text of values) await expect(dialog.getByText(text, {exact:true})).toBeHidden();
  await expect(dialog.locator('.nb-warnings li').first()).toBeVisible();
  if (process.env.SECRETARY_SHOTS) await dialog.screenshot({path: process.env.SECRETARY_SHOTS + '/info-collapsed.png'});
  await usage.click();
  await expect(dialog.getByText('输入（未命中缓存）', {exact:false})).toBeVisible();
  if (process.env.SECRETARY_SHOTS) await dialog.screenshot({path: process.env.SECRETARY_SHOTS + '/info-modal.png'});
  assert.deepEqual(await frame.boundingBox(), origin);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(info).toBeFocused();
  assert.deepEqual(await frame.boundingBox(), origin);
  assert.deepEqual(fixtures.actions, []);
}

async function checkControls(page, reader, fixtures) {
  await more(page);
  await button(page, '增量更新').click();
  const consent = page.getByRole('dialog', { name: '增量更新' });
  await expect(consent).toContainText('¥0.20 – ¥0.45');
  const limit = consent.getByLabel('本次预算上限（元）');
  for (const bad of ['0', '-2', '0.001', '2e3']) {
    await limit.fill(bad);
    await expect(button(consent, '确认整理')).toBeDisabled();
  }
  await limit.fill('0.35');
  await button(consent, '确认整理').click();
  const info = button(reader, '整理详情');
  await expect(info).toContainText('整理中 30%');
  const details = page.getByRole('dialog', { name:'整理详情' });
  await expect(details).toHaveCount(0);
  await info.click();
  const cost = details.getByRole('group',{name:'费用估算'});
  await expect(details.locator('header').getByRole('status')).toHaveText('整理中');
  await expect(cost).toContainText('已用约 ¥0.12');
  await expect(cost).toContainText('预计总额 ¥0.20 – ¥0.45');
  await expect(cost).toContainText('预算上限 ¥0.35');
  await expect(details.locator('.nb-token-breakdown')).toHaveCount(0);
  await expect(details.getByText('7,805,623', {exact:true})).toBeVisible();
  const usage = details.locator('.nb-cost-details summary');
  await usage.click();
  await expect(details.locator('.nb-cost')).toBeHidden();
  await expect(page.locator('.nb-progress')).toContainText('核实本批的结论');
  const meter = page.getByRole('progressbar', { name: '整理总进度' });
  await expect(meter).toHaveAttribute('max', '100');
  await expect(meter).toHaveAttribute('value', '30');
  await expect(page.locator('.nb-progress')).toContainText('已完成 1 / 3 段');
  await expect(page.locator('.nb-progress')).toContainText('正在估算剩余时间');
  await page.route('**/notebook-pause?*', route => route.fulfill({
    status: 503, json: { error: { message: '暂停失败，请稍后重试。' } },
  }), { times: 1 });
  await button(details, '暂停').click();
  const alert = details.getByRole('alert');
  await expect(alert).toHaveText(/暂停失败/);
  await expect(alert).toBeInViewport();
  await button(details, '暂停').click();
  await expect(alert).toHaveCount(0);
  await expect(details.locator('header').getByRole('status')).toHaveText('已暂停');
  await usage.click();
  await expect(cost).toBeVisible();
  await expect(cost).toContainText('预算上限 ¥0.35');
  await button(details, '关闭').click();
  await expect(details).toHaveCount(0);
  await expect(info).toContainText('已暂停');
  await info.click();
  await button(details, '从头整理').click();
  await expect(details).toHaveCount(0);
  const restart = page.getByRole('dialog', { name: '从头整理' });
  await expect(restart).toContainText('¥0.20 – ¥0.45');
  await expect(restart.getByLabel('本次预算上限（元）')).toHaveValue('');
  await button(restart,'取消').click();
  await button(page, '继续整理').click();
  const resume = page.getByRole('dialog', { name: '继续整理' });
  await expect(resume).toContainText('含已用约 ¥0.12');
  const newLimit = resume.getByLabel('本次预算上限（元）');
  await expect(newLimit).toHaveValue('0.35');
  await newLimit.fill('0.1');
  await expect(button(resume, '确认整理')).toBeDisabled();
  await newLimit.clear();
  await button(resume, '确认整理').click();
  await expect(details).toContainText('会话没有新内容');
  await expect(cost).toContainText('预算不限');
  await button(page, '开启自动更新').click();
  const dialog = page.getByRole('dialog', { name: '开启自动更新' });
  await expect(dialog).toContainText('官方 Flash');
  await button(dialog, '取消').click();
  assert.equal(fixtures.actions.includes('notebook-follow'), false);
  await button(page, '开启自动更新').click();
  await button(dialog, '允许自动更新').click();
  await button(page, '停止自动更新').click();
  await expect(button(page, '开启自动更新')).toBeVisible();
  await button(details, '关闭').click();
  assert.deepEqual(fixtures.actions, ['notebook-start', 'notebook-pause', 'notebook-start',
    'notebook-follow', 'notebook-follow']);
}

async function checkFailedUpdate(page, reader, fixtures) {
  const name = await page.locator('.nb-heading h1').innerText();
  const before = fixtures.actions.slice();
  fixtures.failUpdate();
  await button(page, '返回秘书列表').click();
  await button(page, '进入 ' + name).click();
  const info = button(reader, '整理详情');
  await expect(info).toContainText('整理失败');
  await expect(reader.locator('article h1')).toHaveText(title);
  const dialog = page.getByRole('dialog', { name: '整理详情' });
  await expect(dialog).toHaveCount(0);
  await info.click();
  await expect(dialog.locator('header').getByRole('status')).toHaveText('整理失败');
  await expect(dialog).toContainText('更新失败');
  await button(dialog, '重试整理').click();
  const retry = page.getByRole('dialog', { name: '重试整理' });
  await expect(retry).toContainText('官方 Flash');
  await button(retry, '取消').click();
  await button(dialog, '关闭').click();
  assert.deepEqual(fixtures.actions, before);
}

async function checkMobile(page, reader, fixtures) {
  const collapse = button(page, '收起侧边栏');
  if (await collapse.isVisible()) await collapse.click();
  await page.setViewportSize({ width: 390, height: 844 });
  const frame = page.locator('iframe.nb-reader');
  await expect.poll(async () => {
    const box = await frame.boundingBox();
    return box && box.x >= -1 && box.x + box.width <= 391 && box.width > 300 && box.height > 280;
  }).toBe(true);
  await expect(reader.locator('article h1')).toHaveText(title);
  const picker = reader.getByLabel('选择整理版本');
  await expect(picker).toHaveValue('1');
  await expect(picker).toBeVisible();
  const space = reader.locator('#space');
  const top = await space.evaluate(el => (el.scrollTop = 70, el.scrollTop));
  assert.ok(top > 0, '验证弹窗关闭后恢复滚动位置前应先滚动正文');
  await button(reader, '整理详情').click();
  const info = page.getByRole('dialog', { name:'整理详情' });
  await expect(info).toBeVisible();
  assert.ok(await info.evaluate(el => el.scrollWidth <= el.clientWidth));
  if (process.env.SECRETARY_SHOTS) await page.screenshot({path: process.env.SECRETARY_SHOTS + '/info-mobile-failed.png'});
  await info.locator('.nb-cost-details summary').click();
  await expect(info.getByText(/更新失败/)).toBeVisible();
  await expect(button(info, '重试整理')).toBeVisible();
  await button(info, '关闭').click();
  assert.equal(await space.evaluate(el => el.scrollTop), top);
  await picker.selectOption('0');
  await expect(reader.locator('article')).not.toContainText(second.body);
  await picker.selectOption('1');
  await expect(reader.locator('article')).toContainText(second.body);
  const theme = page.locator('.cs-app');
  await theme.evaluate(el => el.style.setProperty('--dsw-alias-label-primary', '#f4f5fc'));
  await expect(reader.locator('body')).toHaveCSS('color', 'rgb(244, 245, 252)');
  await theme.evaluate(el => el.style.removeProperty('--dsw-alias-label-primary'));
  await expect(reader.locator('body')).not.toHaveCSS('color', 'rgb(244, 245, 252)');
  await button(page.getByRole('group', { name: '阅读方式' }), '导图').click();
  await button(reader, '展开全部').click();
  await reader.locator('.node.entry').filter({ hasText: second.title }).click();
  const panel = reader.locator('#detail');
  await expect(panel.locator('h2')).toHaveText(second.title);
  await expect.poll(() => panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await button(panel, '关闭详情').click();
  await button(page, '搜索笔记').click();
  await expect(reader.getByRole('searchbox')).toBeVisible();
  await button(reader, '关闭搜索').click();

  const name = await page.locator('.nb-heading h1').innerText();
  fixtures.restoreSaved();
  await button(page, '返回秘书列表').click();
  await button(page, '进入 ' + name).click();
  await button(reader, '整理详情').click();
  await expect(info.getByText('5,010,000', {exact:true})).toBeVisible();
  assert.ok(await info.evaluate(el => el.scrollWidth <= el.clientWidth));
  if (process.env.SECRETARY_SHOTS) await page.screenshot({path: process.env.SECRETARY_SHOTS + '/info-mobile.png'});
  await button(info, '关闭').click();
}

async function checkSynthesis(page, reader, fixtures) {
  await page.setViewportSize({ width: 1400, height: 880 });
  const views = page.getByRole('group', { name: '阅读方式' });
  await button(views, '笔记').click();
  await expect(reader.locator('article h1')).toHaveText(title);
  const dialog = page.getByRole('dialog', { name: '整理已有笔记' });
  const before = fixtures.actions.slice();
  await more(page);
  await button(page, '整理已有笔记').click();
  await expect(dialog).toContainText('2 章 / 2 节');
  await button(dialog, '取消').click();
  await expect(dialog).toHaveCount(0);
  assert.deepEqual(fixtures.actions, before);
  assert.deepEqual(fixtures.calls, []);
  await more(page);
  await button(page, '整理已有笔记').click();
  await expect(dialog).toContainText('2 章 / 2 节');
  await dialog.getByLabel('本次预算上限（元）').fill('2');
  await button(dialog, '确认整理').click();
  await expect(reader.locator('article h1')).toHaveText(topic, { timeout: 9000 });
  await expect(reader.locator('article')).toContainText(conclusion);
  assert.deepEqual(fixtures.actions, [...before, 'notebook-start']);
  assert.equal(fixtures.calls.length, 2);
  assert.deepEqual(fixtures.calls[1].rows.map(row => row.body), [first.body, second.body]);
  await button(views, '导图').click();
  await reader.locator('.syn-tree button').filter({ hasText: topic }).click();
  await button(reader, question).click();
  await expect(reader.locator('article')).toContainText(conclusion);
  await expect(button(reader,'原笔记')).toHaveCount(0);
  await expect(button(reader,'归纳')).toHaveCount(0);
  const markdown=(await download(page,'md')).toString('utf8');
  assert.ok(markdown.includes(question)&&markdown.includes(conclusion)&&!markdown.includes(first.title));
  const archive=await JSZip.loadAsync(await download(page,'xmind'));
  assert.ok((await archive.file('content.json').async('string')).includes(question));
  await more(page);
  await expect(button(page,'整理已有笔记')).toHaveCount(0);
  await expect(button(page,'查看详细记录')).toHaveCount(0);
  await more(page);
  await checkFinalViews(page, reader);
  assert.equal(fixtures.calls.length, 2);
}

async function checkFinalViews(page, reader) {
  const views = page.getByRole('group', { name: '阅读方式' });
  const notes = reader.locator('.syn-note');
  const timeline = reader.locator('.syn-timeline');
  const event = timeline.locator('.syn-event');
  const editor = reader.locator('.syn-editor');
  const answer = editor.locator('textarea[data-prop=answer]').first();
  const edited = '保留原实例，待新实例验证通过后再切换。';

  // Opening the evidence must never replace the active view with the draft.
  await notes.locator('[data-syn=refs]').click();
  const list = reader.locator('#list');
  await list.locator('[data-syn=source]').filter({ hasText: first.title }).click();
  await expect(list).toContainText(first.body);
  await expect(notes).toContainText(conclusion);
  await list.locator('[data-proof="1"]').first().click();
  const proof = page.getByRole('dialog', { name: /来源证据.*#0/ });
  await expect(proof).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(proof).toBeHidden();
  await button(list, '关闭').click();
  await expect(button(reader, '返回笔记')).toHaveCount(0);
  await expect(notes.locator('h1')).toHaveText(topic);

  for (const [label, panel] of [
    ['笔记', notes], ['导图', reader.locator('.syn-tree')], ['时间线', timeline],
  ]) {
    await button(views, label).click();
    await expect(panel).toBeVisible();
    await expect(reader.locator('#context')).toContainText('1 个专题 · 1 条问答');
    await expect(reader.locator('#space')).not.toContainText(first.title);
    await expect(reader.locator('#space')).not.toContainText(second.title);
    await button(page, '编辑').click();
    await expect(answer).toHaveValue(conclusion);
    await expect(editor.getByLabel('小节正文')).toHaveCount(0);
    if (label === '时间线') {
      await answer.fill('**'+edited+'**');
      await button(page, '保存').click();
    } else {
      await button(page, '取消').click();
    }
    await expect(editor).toHaveCount(0);
    await expect(panel).toBeVisible();
    await expect(button(views, label)).toHaveAttribute('aria-pressed', 'true');
  }

  // Both dated sources contribute to one question. The timeline and its
  // exports must use that question once, with the user's saved answer.
  await expect(event).toHaveCount(1);
  await expect(event).toContainText(question);
  const markdown = (await download(page, 'md')).toString('utf8');
  assert.ok(markdown.includes('**'+edited+'**') && markdown.includes(question) && !markdown.includes(second.title));
  const archive = await JSZip.loadAsync(await download(page, 'xmind'));
  const content = await archive.file('content.json').async('string');
  assert.ok(content.includes(edited) && content.includes(question) && !content.includes(first.title));
  await event.locator('[data-syn=hit]').click();
  await expect(button(views, '笔记')).toHaveAttribute('aria-pressed', 'true');
  await expect(notes.locator('strong').filter({hasText:edited})).toBeVisible();
  await checkFinalEntrances(page, reader, edited, markdown, content);
  await more(page);
  await button(page, '恢复本版原稿').click();
  await button(page, '恢复原稿').click();
  await expect(notes).toContainText(conclusion);
  await expect(notes).not.toContainText(edited);
}

async function checkFinalEntrances(page, reader, edited, markdown, content) {
  await expect(page.locator('.nb-heading h1')).toHaveText(title);
  const name = await page.locator('.nb-heading h1').getAttribute('title');
  const row = page.locator('.nb-volume').filter({ has: button(page, '进入 ' + name) });
  const views = page.getByRole('group', { name: '阅读方式' });
  const notes = reader.locator('.syn-note');
  const tree = reader.locator('.syn-tree');
  const event = reader.locator('.syn-timeline .syn-event');
  const stats = '1 个专题 · 1 条问答';
  const list = reader.locator('#list');
  async function verifyView(label, panel, text) {
    await expect(button(views, label)).toHaveAttribute('aria-pressed', 'true');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText(text);
    await expect(reader.locator('#context')).toContainText(stats);
    await expect(reader.locator('#space')).not.toContainText(first.title);
    await expect(reader.locator('#space')).not.toContainText(second.title);
    await expect(button(reader, '返回笔记')).toHaveCount(0);
  }
  async function reopen(entry) {
    await button(page, '返回秘书列表').click();
    await expect(row.locator('.nb-volume-stats')).toHaveText(stats);
    await entry.click();
  }
  async function verifyExports() {
    assert.equal((await download(page, 'md')).toString('utf8'), markdown);
    const archive = await JSZip.loadAsync(await download(page, 'xmind'));
    assert.equal(await archive.file('content.json').async('string'), content);
  }

  // The secretary name and the notebook title share the default row button.
  await reopen(row.getByText(name, { exact: true }));
  await verifyView('笔记', notes, edited);
  await verifyExports();
  await reopen(row.getByText(title, { exact: true }));
  await verifyView('笔记', notes, edited);
  await notes.locator('[data-syn=branch]').click();
  await verifyView('导图', tree, question);
  await button(views, '时间线').click();
  await verifyView('时间线', event, edited);
  await button(views, '笔记').click();
  await verifyView('笔记', notes, edited);

  await reopen(button(row, '打开 ' + name + ' 的导图'));
  await verifyView('导图', tree, topic);
  await tree.locator('[data-syn=branch]').click();
  await verifyView('导图', tree, question);
  await verifyExports();
  // A reference lookup from the map must not navigate away from the topic.
  await button(page, '搜索笔记').click();
  await reader.getByRole('searchbox').fill('#1');
  await reader.locator('#matches [data-syn=proof]').click();
  await expect(list).toContainText(first.body);
  await button(list, '关闭').click();
  await verifyView('导图', tree, question);
  await button(reader, question).click();
  await verifyView('笔记', notes, edited);

  await reopen(button(row, '打开 ' + name + ' 的时间线'));
  await verifyView('时间线', event, edited);
  await verifyExports();
  await event.locator('[data-syn=refs]').click();
  await list.locator('[data-syn=source]').filter({ hasText: second.title }).click();
  await expect(list).toContainText(second.body);
  await button(list, '关闭').click();
  await verifyView('时间线', event, edited);
  await event.locator('[data-syn=hit]').click();
  await verifyView('笔记', notes, edited);
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1500, height: 960 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', msg => {
    if (msg.type() !== 'error') return;
    if (msg.location().url.includes('/notebook-pause?') && msg.text().includes('503')) return;
    errors.push(msg.text());
  });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== target.origin || url.pathname === '/unsafe' || url.pathname === '/api/cognitive-secretary/process') {
      errors.push('意外的外部资源、测试探针或模型请求');
      return route.abort();
    }
    return route.continue();
  });
  await page.goto(start);
  const proceed = button(page, '继续');
  await proceed.waitFor({ timeout: 2500 }).catch(() => {});
  if (await proceed.isVisible()) await proceed.click();
  await page.keyboard.press('Escape');
  await button(page, '秘书').click();
  await expect(page.locator('.cs-hub')).toBeVisible();
  const source = await seedSession(page);
  const fixtures = notebookRoutes(source, errors);
  await page.route(url => url.origin === target.origin && url.pathname.startsWith('/api/cognitive-secretary/notebook'), fixtures.handle);
  await page.route(url => url.origin === target.origin && url.pathname === '/api/cognitive-secretary/secretaries', fixtures.catalogue);
  await create(page, source, fixtures);
  const reader = page.frameLocator('iframe.nb-reader');
  await expect(page.locator('iframe.nb-reader')).toHaveAttribute('sandbox', 'allow-scripts');
  await checkInfo(page, reader, fixtures);
  await checkReader(page, reader);
  await checkVersions(page, reader, fixtures);
  await checkEditing(page,reader);
  await checkControls(page, reader, fixtures);
  await checkFailedUpdate(page, reader, fixtures);
  await checkMobile(page, reader, fixtures);
  await checkSynthesis(page, reader, fixtures);
  await expect(page.locator('.nb-error, .cs-global-error')).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.__badNotebook), undefined);
  assert.deepEqual(errors, []);
  console.log('DSH 会话笔记浏览器回归通过。已验证成稿三视图、编辑、证据回查、文稿、搜索、版本、导出、增量控制、已有笔记整理授权、窄屏和脚本隔离。');
} finally {
  await browser.close();
}
