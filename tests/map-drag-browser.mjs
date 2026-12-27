import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { seedSession, installGraph } from './browser-source-fixture.mjs';

const url = process.env.SECRETARY_TEST_URL;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
await mkdir('.runtime/screenshots', { recursive: true });
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } }), errors = [];
  page.setDefaultTimeout(12000);
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(url); await page.waitForTimeout(1500);
  if (await page.getByRole('button', { name: '继续', exact: true }).isVisible()) await page.getByRole('button', { name: '继续', exact: true }).click();
  await page.waitForTimeout(500); await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '秘书', exact: true }).click();
  const call = async (path, body, id) => {
    const target = new URL(`/api/cognitive-secretary/${path}`, url); if (id) target.searchParams.set('secretaryId', id);
    const response = body === undefined ? await page.request.get(target.href) : await page.request.post(target.href, { data: body });
    const result = await response.json(); assert.equal(response.status(), 200, JSON.stringify(result)); return result;
  };
  const title = `分支拖动测试 ${Date.now()}`;
  const source = await seedSession(page);
  await page.getByRole('button', { name: '创建秘书', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator(`input[value="${source.id}"]`).check();
  await dialog.getByLabel('秘书名称', { exact: true }).fill(title);
  await dialog.getByRole('button', { name: '仅创建', exact: true }).click();
  await expect(page.locator('.cs-workspace h1')).toHaveText(title);
  const { id } = (await call('secretaries')).find(s => s.name === title);
  const read = async () => (await call('state', undefined, id)).state;
  const commit = async operations => call('commit', { expectedRevision: (await read()).revision, operations }, id);
  const node = id => page.locator(`.react-flow__node[data-id="${id}"]`);
  const refresh = async () => { await page.getByRole('button', { name: '刷新', exact: true }).click(); await page.waitForTimeout(450); };
  await installGraph(page, id); await refresh();
  await page.getByRole('button', { name: '认知导图', exact: true }).click();
  await expect(node('d-100')).toBeVisible(); await page.waitForTimeout(600);
  const beforeFold = await read();
  await node('d-100').getByRole('button', { name: '折叠分支' }).click();
  await expect(node('d-report')).toHaveCount(0);
  assert.deepEqual(await read(), beforeFold);
  await node('d-100').getByRole('button', { name: '展开分支' }).click();
  await expect(node('d-report')).toBeVisible();
  await page.waitForTimeout(400);
  const start = async (from, to) => {
    const a = await node(from).boundingBox(), b = typeof to === 'string' ? await node(to).boundingBox() : to;
    await page.mouse.move(a.x + 35, a.y + a.height / 2);
    await page.mouse.down(); await page.mouse.move(a.x + 45, a.y + a.height / 2, { steps: 3 });
    await page.mouse.move(b.x + b.width - 12, b.y + b.height / 2, { steps: 18 });
    await page.waitForTimeout(150);
  };
  const end = async () => { await page.mouse.up(); await page.waitForTimeout(500); };

  let before = await read();
  await start('d-100', 'd-200');
  await expect(node('d-200').locator('.drop-target')).toBeVisible();
  await expect(page.locator('.cs-reparent-preview')).toHaveCount(1);
  await expect(page.locator('.dragging-branch')).toHaveCount(4);
  await page.screenshot({ path: '.runtime/screenshots/branch-drag-preview.png' });
  await end();
  await expect.poll(async () => (await read()).placements['d-100'].parentId).toBe('d-200');
  let after = await read();
  assert.equal(after.revision, before.revision + 1);
  assert.deepEqual(after.objects, before.objects); assert.deepEqual(after.relations, before.relations);
  for (const p of ['d-cfg', 'd-change', 'd-report', 'd-shared']) assert.deepEqual(after.placements[p], before.placements[p]);
  assert.equal((await call('history', undefined, id))[0].summary, '拖动分支调整父级');

  before = await read();
  await start('d-100', 'd-cfg');
  await expect(page.locator('.drop-target,.cs-reparent-preview')).toHaveCount(0);
  await end(); assert.deepEqual(await read(), before);
  await start('d-100', 'd-200'); await end(); assert.deepEqual(await read(), before);
  const pane = await page.locator('.cs-map-surface').boundingBox();
  await start('d-100', { x: pane.x + 90, y: pane.y + 130, width: 1, height: 1 }); await end();
  assert.deepEqual(await read(), before);

  await start('d-100', 'd-root'); await expect(page.locator('.cs-reparent-preview')).toHaveCount(1);
  await page.keyboard.press('Escape'); await end();
  assert.deepEqual(await read(), before); await expect(page.locator('.dragging-branch,.drop-target')).toHaveCount(0);
  await start('d-100', 'd-root'); await page.evaluate(() => window.dispatchEvent(new Event('blur'))); await end();
  assert.deepEqual(await read(), before);

  // An external update during a drag must not get overwritten, even after a polling tick.
  await start('d-100', 'd-root');
  await commit([{ type: 'object.update', id: 'demo-config', patch: { status: '外部复核' } }]);
  before = await read(); await page.waitForTimeout(2600);
  await expect(page.locator('.cs-reparent-preview')).toHaveCount(1); await end();
  await expect(page.locator('.cs-map-edit-error')).toBeVisible();
  assert.deepEqual(await read(), before);
  await expect(page.locator('.dragging-branch,.drop-target,.cs-reparent-preview')).toHaveCount(0);
  await refresh();

  // Retry from the new base, then move a shared object reference to a collapsed parent.
  await start('d-100', 'd-root'); await end();
  await expect.poll(async () => (await read()).placements['d-100'].parentId).toBe('d-root');
  await node('d-200').getByRole('button', { name: '折叠分支' }).click();
  await expect(node('d-shared')).toHaveCount(0);
  await page.waitForTimeout(400);
  before = await read(); await start('d-cfg', 'd-200'); await end();
  after = await read(); assert.equal(after.placements['d-cfg'].parentId, 'd-200');
  assert.deepEqual(after.placements['d-200'], before.placements['d-200']); assert.equal(after.revision, before.revision + 1);
  assert.deepEqual(after.objects, before.objects); assert.deepEqual(after.relations, before.relations);
  assert.deepEqual(after.placements['d-shared'], before.placements['d-shared']);
  await expect(node('d-shared')).toBeVisible();

  before = await read();
  await page.getByRole('button', { name: '自由布局', exact: true }).click(); await page.waitForTimeout(500);
  await start('d-report', 'd-200'); await expect(page.locator('.cs-reparent-preview,.drop-target')).toHaveCount(0); await end();
  after = await read(); assert.equal(after.placements['d-report'].parentId, 'd-100');
  assert.deepEqual(after, before);
  assert.ok(await page.evaluate(id => Object.values(JSON.parse(localStorage.getItem(`cognitive-secretary:map-view:${id}`))).some(view => view.positions?.['d-report']?.x !== undefined), id));
  await page.getByRole('button', { name: '重新自动布局', exact: true }).click(); await page.waitForTimeout(600);
  assert.deepEqual(await read(), before);

  await page.reload(); await page.waitForTimeout(1400);
  if (!(await page.locator('.cs-app').count())) await page.getByRole('button', { name: '秘书', exact: true }).click();
  if (await page.locator('.cs-hub').count()) await page.getByRole('button', { name: `进入 ${title}`, exact: true }).click();
  await expect(page.getByRole('combobox', { name: '导图会话' })).toHaveCount(0);
  await expect(node('d-cfg')).toBeVisible();
  assert.equal((await read()).placements['d-cfg'].parentId, 'd-200');
  for (const width of [1600, 1280]) {
    await page.setViewportSize({ width, height: 900 }); await page.waitForTimeout(600);
    await page.screenshot({ path: `.runtime/screenshots/branch-drag-${width}.png` });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    const rectangles = await page.locator('.cs-node').evaluateAll(nodes => nodes.map(n => { const r = n.getBoundingClientRect(); return { x:r.x, y:r.y, width:r.width, height:r.height }; }));
    for (const [i,a] of rectangles.entries()) for (const b of rectangles.slice(i+1)) assert.ok(!(a.x < b.x+b.width && a.x+a.width>b.x && a.y < b.y+b.height && a.y+a.height>b.y));
  }
  assert.deepEqual(errors, []);
  console.log('PASS drag branch/preview/subtree; invalid/empty/unchanged/cancel/blur; concurrent edit conflict; collapsed target/shared reference; manual position mode; version/reload; desktop layout');
} catch (error) {
  const page = browser.contexts()[0]?.pages()[0];
  if (page) { await page.screenshot({ path: '.runtime/screenshots/branch-drag-failure.png' }); console.error(await page.locator('.cs-app').ariaSnapshot()); }
  throw error;
} finally { await browser.close(); }
