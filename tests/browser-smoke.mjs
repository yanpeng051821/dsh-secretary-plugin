import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { seedSession, installGraph } from './browser-source-fixture.mjs';

const url = process.env.SECRETARY_TEST_URL;
if (!url) throw new Error('SECRETARY_TEST_URL required');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  page.setDefaultTimeout(12000);
  // Run against --legacy-fixture in an isolated synthetic checkout.
  async function enter(name, tab) {
    await page.getByRole('button', { name: '进入 ' + name, exact: true }).click();
    await page.locator('.cs-tabs').waitFor();
    await page.getByRole('button', { name: tab, exact: true }).click();
  }
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(url);
  await page.waitForTimeout(1200);
  if (await page.getByRole('button', { name: '继续', exact: true }).isVisible()) await page.getByRole('button', { name: '继续', exact: true }).click();
  await page.waitForTimeout(500); await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '秘书', exact: true }).click();
  await page.locator('.cs-app').waitFor();
  let secretaryId;
  const scoped = path => path.startsWith('cognitive-secretary/') && !['secretaries', 'create', 'models', 'sources'].includes(path.split('/')[1]) ? `${path}${path.includes('?') ? '&' : '?'}secretaryId=${secretaryId}` : path;
  const call = (path, body) => page.evaluate(async ({ path, body }) => {
    const r = await fetch(`/api/${path}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  }, { path: scoped(path), body });
  const anonymous = await fetch(new URL('/api/cognitive-secretary/state', url));
  assert.ok([401, 403].includes(anonymous.status), `unauthenticated state returned ${anonymous.status}`);
  const source = await seedSession(page), sourceId = source.id;
  const created = await call('cognitive-secretary/create', { name: `Smoke ${Date.now()}`, sources: [source] }); assert.equal(created.status, 200);
  secretaryId = created.data.id;
  await installGraph(page, secretaryId);
  let result;
  await enter(created.data.name, '认知导图');
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await page.locator('.cs-node').first().waitFor();
  assert.ok(await page.locator('.cs-node').count() >= 7);
  await page.locator('.cs-node').filter({ hasText: '消息大小 1k' }).first().click();
  await expect(page.locator('.cs-inspector')).toHaveCount(0);
  await page.getByRole('button', { name: '打开详情', exact: true }).click();
  await page.getByRole('button', { name: '编辑基本信息', exact: true }).click();
  const inspector = page.locator('.cs-inspector');
  const revised = `消息大小 1k · 复核 ${Date.now()}`;
  await inspector.getByLabel('名称', { exact: true }).fill(revised);
  await inspector.getByRole('button', { name: '保存修改', exact: true }).click();
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.cs-node').filter({ hasText: revised }).count(), 2);
  await page.getByRole('button', { name: '编辑基本信息', exact: true }).click();
  await inspector.getByLabel('名称', { exact: true }).fill(`${revised} · 未提交草稿`);
  let conflictState = (await call('cognitive-secretary/state')).data.state;
  await call('cognitive-secretary/commit', { expectedRevision: conflictState.revision, summary: 'Concurrent correction fixture', operations: [{ type: 'object.update', id: 'demo-config', patch: { status: '并发修正' } }] });
  await inspector.getByRole('button', { name: '保存修改', exact: true }).click();
  await expect(inspector.locator('.cs-error')).toContainText('草稿仍保留');
  assert.match(await inspector.getByLabel('名称', { exact: true }).inputValue(), /未提交草稿/);
  await inspector.getByRole('button', { name: '恢复当前值', exact: true }).click();
  await inspector.getByRole('button', { name: '关闭详情' }).click();
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: '添加节点', exact: true }).click();
  const eventTitle = `本地用户新事件 ${Date.now()}`;
  await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill(eventTitle);
  await page.getByRole('dialog').getByRole('combobox').first().selectOption('event');
  await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
  await expect(page.locator('.cs-node').filter({ hasText: eventTitle })).toHaveCount(1);
  await page.getByRole('button', { name: '对象目录', exact: true }).click();
  await page.getByRole('textbox', { name: '搜索对象' }).fill(eventTitle);
  assert.equal(await page.locator('.cs-main tbody tr').count(), 1);
  await mkdir('.runtime/screenshots', { recursive: true });
  await page.getByRole('button', { name: '认知导图', exact: true }).click();
  await page.screenshot({ path: '.runtime/screenshots/desktop-1600.png' });
  await page.setViewportSize({ width: 1280, height: 800 }); await page.waitForTimeout(200);
  await page.screenshot({ path: '.runtime/screenshots/desktop-1280.png' });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
  console.log('PASS browser: plugin panel, demo graph, shared-object edit, create, search, desktop framing');

  if (process.env.SECRETARY_SYNTHETIC === '1') {
    let state = (await call('cognitive-secretary/state')).data.state;
    result = await call('cognitive-secretary/commit', { expectedRevision: state.revision, summary: 'Configure local test provider', operations: [{ type: 'settings.update', patch: { consent: true, provider: 'secretary-test', model: 'synthetic-kit', automatic: false } }] }); assert.equal(result.status, 200);
    result = await call('cognitive-secretary/process', { sourceId }); assert.equal(result.status, 200);
    for (let i = 0; i < 30; i++) {
      await page.waitForTimeout(500); state = (await call('cognitive-secretary/state')).data.state;
      const s = state.sources[sourceId];
      if (s.status === 'error') throw new Error(`Real DSH agent failed: ${s.error}`);
      if (s.cursor >= 0) break;
    }
    assert.ok(state.sources[sourceId].cursor >= 0, 'native agent did not advance checkpoint');
    assert.ok(Object.values(state.objects).some(o => o.id.startsWith('synthetic-task-')), 'native Kit call did not create object');
    const beforeCursor = state.sources[sourceId].cursor;
    result = await call('cognitive-secretary/commit', { expectedRevision: state.revision, summary: 'Enable local automatic fixture', operations: [{ type: 'source.update', id: sourceId, patch: { tracking: true } }, { type: 'settings.update', patch: { automatic: true } }] }); assert.equal(result.status, 200);
    const append = await call('secretary-test/append', { id: source.locator }); assert.equal(append.status, 200, JSON.stringify(append));
    // No process request: the host observer/timer must independently run the secretary.
    await page.goto('about:blank');
    for (let i = 0; i < 35; i++) {
      await new Promise(r => setTimeout(r, 500));
      const r = await page.request.get(new URL(`/api/${scoped('cognitive-secretary/state')}`, url).href); state = (await r.json()).state;
      if (state.sources[sourceId].status === 'error') throw new Error(state.sources[sourceId].error);
      if (state.sources[sourceId].cursor > beforeCursor) break;
    }
    assert.ok(state.sources[sourceId].cursor > beforeCursor, 'automatic observer did not process appended source while UI closed');
    const disabled = await page.request.post(new URL(`/api/${scoped('cognitive-secretary/commit')}`, url).href, { data: { expectedRevision: state.revision, summary: 'End synthetic automatic fixture', operations: [{ type: 'source.update', id: sourceId, patch: { tracking: false } }, { type: 'settings.update', patch: { automatic: false } }] } }); assert.equal(disabled.status(), 200);
    console.log('PASS integration: native DSH session -> real Agent -> mock provider -> Kit; automatic append processed with UI closed');
    await page.goto(url);
    await page.getByRole('button', { name: '秘书', exact: true }).click();
    for (const [model, expected, steps] of [['synthetic-limit', 'committed', 1], ['synthetic-repeat-limit', 'failed', 1],
      ['synthetic-reminder', 'committed', 2], ['synthetic-context', 'committed', 1]]) {
      const next = await call('cognitive-secretary/create', { name: model, sources: [source], settings: { provider: 'secretary-test', model, consent: true } });
      assert.equal(next.status, 200);
      secretaryId = next.data.id;
      const previewRange = async () => (await call(`cognitive-secretary/preview?sourceId=${sourceId}`)).data.range;
      let preview = await previewRange();
      assert.ok(preview.to > preview.from);
      assert.equal((await call('cognitive-secretary/process', { sourceId })).status, 200);
      let current;
      if (model === 'synthetic-repeat-limit') {
        await expect.poll(async () => {
          current = (await call('cognitive-secretary/state')).data;
          return current.coverage[sourceId]?.batchRun?.outcome;
        }).toBe('committed');
        const header = current.coverage[sourceId].batchRun, last = header.attempts.at(-1);
        assert.ok(header.attempts.slice(0, -1).every(a => a.code === 'model-output-limit'));
        assert.deepEqual([last.userMessages, last.evidenceEntries, last.steps, header.operations], [0, 0, 0, 0]);
        assert.ok(header.trace.some(e => e.stage === 'agent' && e.outcome === 'skipped'));
        assert.equal(current.state.sources[sourceId].cursor, last.to);
        preview = await previewRange();
        assert.equal(preview.from, last.to + 1);
        assert.equal((await call('cognitive-secretary/process', { sourceId })).status, 200);
      }
      await expect.poll(async () => {
        current = (await call('cognitive-secretary/state')).data;
        return current.coverage[sourceId]?.batchRun?.outcome;
      }).toBe(expected);
      const { attempts } = current.coverage[sourceId].batchRun;
      assert.equal(attempts.at(-1).steps, steps);
      if (model !== 'synthetic-reminder') {
        const expectedRanges=[[preview.from,preview.to]];
        do {
          const last=expectedRanges.at(-1);
          expectedRanges.push([last[0],last[0]+Math.floor((last[1]-last[0]+1)/2)-1]);
        } while (expected==='failed' && expectedRanges.length<4 && expectedRanges.at(-1)[1]>preview.from);
        assert.deepEqual(attempts.map(a=>[a.from,a.to]),expectedRanges);
        assert.equal(attempts[0].code, model === 'synthetic-context' ? 'model-context-limit' : 'model-output-limit');
        assert.equal(current.state.sources[sourceId].cursor, expected === 'failed' ? preview.from - 1 : attempts[1].to);
      } else assert.equal(current.state.sources[sourceId].cursor, preview.to);
      if (expected === 'failed') {
        await enter(model, '处理工作台');
        const activity = page.locator('.cs-log-panel');
        await expect(page.locator('.cs-batch-pipeline li.failed')).toBeVisible();
        await expect(activity).toContainText('达到模型输出上限');
        await activity.getByText(/^执行证据/).click();
        await expect(activity).toContainText('模型步骤');
        await expect(activity).toContainText('model-output-limit');
        await expect(page.locator('.cs-run-overview')).toContainText(`#${preview.from - 1}`);
        await page.screenshot({ path: '.runtime/screenshots/batch-failure.png' });
        await page.goto(url);
        await page.getByRole('button', { name: '秘书', exact: true }).click();
      }
    }
    console.log('PASS integration: input and output limits, contiguous retry, failed checkpoint retention, and one native submit reminder');
    const jobSpace = await call('cognitive-secretary/create', { name: '历史作业回归', sources: [source],
      settings: { provider: 'secretary-test', model: 'synthetic-tool-json', batchSize: 1, consent: true } });
    assert.equal(jobSpace.status, 200);
    secretaryId = jobSpace.data.id;
    await enter('历史作业回归', '处理工作台');
    await page.getByRole('radio', { name: /全量处理现有历史/ }).check();
    const processHistory = page.getByRole('button', { name: '启动全量处理', exact: true });
    await expect(processHistory).toHaveClass(/\bprimary\b/);
    await processHistory.click();
    await expect.poll(async () => (await call('cognitive-secretary/state')).data.coverage[sourceId].historyJob?.status, { timeout: 45000 }).toBe('completed');
    await expect(page.locator('.cs-batch-list')).toContainText('已提交');
    const batches = await call(`cognitive-secretary/history-batches?sourceId=${sourceId}`);
    assert.equal(batches.status, 200);
    const fallbackBatches = batches.data.filter(batch => batch.attempts[0]?.code === 'model-tool-json');
    assert.ok(fallbackBatches.length >= 2 && batches.data.every(batch => batch.outcome === 'committed'));
    for (const { attempts } of fallbackBatches) {
      assert.deepEqual(attempts.map(a => a.submission), ['tool', 'text']);
      assert.deepEqual([attempts[0].from, attempts[0].to], [attempts[1].from, attempts[1].to]);
      assert.equal(attempts[1].rejectedSubmissions, 1);
      assert.equal(attempts[1].submitAttempts, 2);
    }
    const finishedJob = (await call('cognitive-secretary/state')).data;
    assert.equal(finishedJob.state.sources[sourceId].cursor, finishedJob.coverage[sourceId].historyJob.to);
    assert.equal(Object.keys(finishedJob.state.objects).filter(id => id.startsWith('recovered-')).length, fallbackBatches.length);
    const audit = (await call(`cognitive-secretary/recent-batches?sourceId=${sourceId}`)).data;
    const recovered = audit.find(batch => batch.attempts[0]?.code === 'model-tool-json');
    assert.ok(recovered.trace.some(entry => entry.stage === 'model-response' && entry.code === 'model-tool-json' && entry.agentId));
    assert.ok(recovered.trace.some(entry => entry.stage === 'stage' && entry.code === 'evidence-scope' && entry.operation === 1));
    assert.equal(recovered.trace.at(-1).stage, 'commit');
    assert.equal(recovered.trace.at(-1).revision, recovered.revision);
    console.log('PASS integration: one history request, malformed tool responses recovered through text, persisted batches, fixed target reached');
  }
  assert.deepEqual(errors, []);
} finally { await browser.close(); }
