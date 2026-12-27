import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { seedSession, installGraph } from './browser-source-fixture.mjs';

async function checkWorkspacePicker(page, dialog) {
  const name = '产品设计';
  const long = '数据平台与分布式消息服务跨版本性能验证工作区';
  const workspaces = [name, name, name, name, '个人笔记', '接口开发', long, 'default-workspace', '项目资料'];
  const titles = ['确认图书馆预约流程', '讨论小程序首页布局', '整理交互设计评审意见', '检查移动端适配'];
  await page.route(url => url.pathname === '/api/cognitive-secretary/sources', async route => {
    const actual = await (await route.fetch()).json();
    const extra = workspaces.map((title, i) => ({
      id: 'fixture-' + i, kind: 'dsh', title: titles[i] ?? title + '会话', updatedAt: Date.now() + 10000 - i,
      workspace: { id: title, title },
    }));
    await route.fulfill({ json: [...extra, ...actual] });
  }, {times:1});
  await page.getByRole('button', { name: '创建秘书', exact: true }).click();
  const field = dialog.getByRole('searchbox');
  const trigger = dialog.getByRole('combobox', {name:'筛选工作区'});
  const menu = dialog.getByRole('listbox', {name:'工作区'});
  const option = label => menu.getByRole('option', {name:label, exact:true});
  await expect(trigger).toHaveText('全部工作区');
  await trigger.press('ArrowDown');
  await expect(menu).toBeVisible();
  await trigger.press('ArrowDown');
  await trigger.press('Enter');
  await expect(trigger).toHaveText(name);
  await expect(dialog.getByRole('radio')).toHaveCount(4);
  await expect(trigger).toBeFocused();
  const viewport = page.viewportSize();
  for (const [size, label] of [[viewport, 'desktop'], [{width:390, height:844}, 'mobile']]) {
    await page.setViewportSize(size);
    await trigger.click();
    await expect(option(name)).toHaveAttribute('aria-selected', 'true');
    const button = await trigger.boundingBox(), search = await field.locator('..').boundingBox();
    assert.equal(button.height, search.height);
    assert.equal(button.y, search.y);
    const box = await menu.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= size.width && box.y >= button.y + button.height + 5 && box.y + box.height <= size.height);
    assert.ok(await menu.evaluate(el => el.scrollWidth === el.clientWidth));
    if (process.env.SECRETARY_SHOTS) {
      const rect = await dialog.boundingBox();
      const clip = { x: rect.x - 8, y: rect.y - 8, width: rect.width + 16, height: Math.max(rect.height, box.y + box.height - rect.y) + 16 };
      await page.screenshot({ clip, animations:'disabled', path:process.env.SECRETARY_SHOTS+'/workspace-'+label+'.png' });
    }
    await trigger.press('End');
    await trigger.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveText(name);
  }
  await trigger.click();
  await option(long).click();
  await expect(trigger).toHaveText(long);
  await expect(dialog.getByRole('radio')).toHaveCount(1);
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  await trigger.click();
  assert.ok(await menu.evaluate(el => {
    const box = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(box.x + 16, box.bottom - 12));
  }), '选项列表不能被弹窗底栏或滚动区域裁切');
  await trigger.press('Tab');
  await expect(menu).toHaveCount(0);
  await expect(dialog.getByRole('button', {name:'刷新可选会话'})).toBeFocused();
  await trigger.click();
  await field.click();
  await expect(menu).toHaveCount(0);
  await expect(field).toBeFocused();
  await field.fill('图书馆');
  await expect(dialog).toContainText('没有匹配的会话');
  await trigger.press('Enter');
  await trigger.press('Home');
  await trigger.press('Enter');
  await expect(trigger).toHaveText('全部工作区');
  await expect(dialog.getByRole('radio')).toHaveCount(1);
  await field.clear();
  await page.setViewportSize(viewport);
}

const target = new URL(process.env.SECRETARY_TEST_URL);
assert.ok(target.hostname === '127.0.0.1' && target.port && !['3081','3083','3084','3085','55551'].includes(target.port));
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(12000);
  const interactions = [];
  await page.route(url => /^\/api\/cognitive-secretary\/(?:notebook-start|process|history-start|notebook-follow)$/.test(url.pathname), route => {
    interactions.push(route.request().url().split('?')[0]);
    return route.abort();
  });
  await page.goto(process.env.SECRETARY_TEST_URL);
  await page.waitForTimeout(1500);
  if (await page.getByRole('button', { name: '继续', exact: true }).isVisible()) await page.getByRole('button', { name: '继续', exact: true }).click();
  await page.waitForTimeout(500); await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '秘书', exact: true }).click();
  await page.locator('.cs-hub').waitFor();
  const call = async (path, body, id) => {
    const url = new URL(`/api/cognitive-secretary/${path}`, process.env.SECRETARY_TEST_URL);
    if (id) url.searchParams.set('secretaryId', id);
    const response = body === undefined ? await page.request.get(url.href) : await page.request.post(url.href, { data: body });
    return { status: response.status(), data: await response.json() };
  };
  let catalog = (await call('secretaries')).data;
  if (catalog.length === 0) await expect(page.getByRole('heading', { name: '还没有秘书' })).toBeVisible();
  assert.equal((await call('state')).status, 400, 'workspace endpoints must require secretary identity');
  assert.equal((await call('state', undefined, '../../cognition')).status, 400);
  const before = catalog.length;
  const invalid = await call('create', { name: 'Invalid source', sources: [{ kind: 'codebuddy', locator: '/does-not-exist.jsonl', title: 'missing' }] });
  assert.notEqual(invalid.status, 200);
  assert.equal((await call('secretaries')).data.length, before);
  const seeded = await seedSession(page), other = await seedSession(page);
  const suffix = Date.now();
  const firstName = `长稳测试秘书 ${suffix}`;
  const dialog = page.getByRole('dialog', { name: '创建秘书' });
  await checkWorkspacePicker(page, dialog);
  const pick = id => dialog.locator('input[name=primary-session][value="' + id + '"]');
  await expect(dialog.getByRole('button', { name: '创建并预估费用', exact: true })).toHaveCount(0);
  await expect(dialog.getByLabel('Agent 模型', { exact: true })).toHaveCount(0);
  await expect(dialog.getByText(seeded.workspace, { exact: true }).first()).toBeAttached();
  await expect(dialog.getByText(other.workspace, { exact: true }).first()).toBeAttached();
  await expect(dialog.getByText(seeded.title, { exact: true })).toBeVisible();
  await pick(other.id).check();
  await expect(dialog.getByLabel('秘书名称', { exact: true })).toHaveValue(other.title);
  await dialog.getByLabel('搜索可关联会话').fill(seeded.id);
  await expect(dialog.getByRole('button', { name: '创建并预估费用', exact: true })).toHaveCount(0);
  await dialog.getByLabel('搜索可关联会话').press('Enter');
  await expect(pick(seeded.id)).toBeChecked();
  await expect(dialog.getByLabel('秘书名称', { exact: true })).toHaveValue(seeded.title);
  await expect(dialog.locator('input[type=radio]:checked')).toHaveCount(1);
  await expect(dialog.getByRole('button', { name: '仅创建', exact: true })).toBeEnabled();
  await expect(dialog.getByRole('button', { name: '创建并预估费用', exact: true })).toBeEnabled();
  await expect(dialog).toContainText('按用量计费');
  await mkdir('.runtime/screenshots', { recursive: true });
  await page.screenshot({ animations:'disabled', path: '.runtime/screenshots/create-sessions.png' });
  await expect(dialog.getByText(/更多选项|旧版工作区|对象建模|建模约定/)).toHaveCount(0);
  await dialog.getByLabel('秘书名称', { exact: true }).fill(firstName);
  await dialog.getByRole('button', { name: '仅创建', exact: true }).click();
  await expect(page.locator('.cs-workspace h1')).toHaveText(firstName);
  catalog = (await call('secretaries')).data;
  const first = catalog.find(s => s.name === firstName);
  const state = (await call('state', undefined, first.id)).data.state;
  assert.equal(state.settings.provider, '');
  assert.equal(state.settings.consent, false);
  assert.equal(state.settings.automatic, false);
  assert.equal(Object.values(state.sources)[0].locator, seeded.id);
  assert.equal((await call('associate', { source: other, expectedRevision: state.revision }, first.id)).status, 409);
  assert.equal((await call('demo', {}, first.id)).status, 409);
  const button = name => page.getByRole('button', {name, exact:true});
  const settings = async () => {
    await page.locator('.nb-more summary').click();
    await button('秘书设置').click();
    await expect(page.getByRole('dialog', {name:'秘书设置'})).toContainText(seeded.title);
  };
  const noLegacy = async () => {
    await expect(page.locator('.cs-tabs, .cs-map, .cs-inspector')).toHaveCount(0);
    await expect(page.getByText(/工作台|旧版工作区|对象目录|认知导图|对象建模|处理下一批/)).toHaveCount(0);
  };
  await expect(button('开始整理')).toBeVisible();
  await noLegacy();
  await installGraph(page, first.id);
  const withGraph = (await call('state', undefined, first.id)).data.state;
  await button('返回秘书列表').click();
  await button('未整理').click();
  await expect(button('进入 '+firstName)).toContainText('未整理');
  await expect(button('配置 '+firstName)).toHaveCount(0);
  await expect(button('打开 '+firstName+' 的导图')).toHaveCount(0);
  await button('进入 '+firstName).click();
  await expect(button('开始整理')).toBeVisible();
  await noLegacy();
  assert.deepEqual((await call('state', undefined, first.id)).data.state, withGraph);
  await settings();
  await expect(button('保存')).toBeDisabled();
  await page.screenshot({animations:'disabled', path:'.runtime/screenshots/secretary-settings.png'});
  await page.setViewportSize({width:390,height:844});
  await expect(button('保存')).toBeInViewport();
  assert.equal(await page.getByRole('dialog', {name:'秘书设置'}).evaluate(el=>el.scrollWidth>el.clientWidth),false);
  await page.setViewportSize({width:1440,height:1000});
  await page.getByLabel('秘书名称',{exact:true}).fill('临时名称');
  await page.keyboard.press('Escape');
  await expect(page.locator('.cs-workspace h1')).toHaveText(firstName);
  await settings();
  const updatedName = firstName+' 修订';
  const data = {name:updatedName, description:'每周整理长稳进展'};
  const edit = async () => {
    await page.getByLabel('秘书名称',{exact:true}).fill(data.name);
    await page.getByLabel('描述',{exact:true}).fill(data.description);
    await button('保存').click();
  };
  // Concurrent updates must never be overwritten silently.
  const external = await call('commit', { expectedRevision:withGraph.revision, operations:[
    { type:'profile.update', patch:{description:'别处修改'} }
  ] }, first.id);
  assert.equal(external.status, 200);
  await edit();
  await expect(page.getByRole('dialog')).toContainText('资料已在别处修改');
  await button('重新读取').click();
  await expect(page.getByLabel('描述',{exact:true})).toHaveValue('别处修改');
  await edit();
  await expect(page.locator('.cs-workspace h1')).toHaveText(updatedName);
  const revised = (await call('state', undefined, first.id)).data.state;
  assert.deepEqual(revised.profile, data);
  for(const key of ['objects','relations','placements','sources','settings','proposals']){
    assert.deepEqual(revised[key],withGraph[key]);
  }
  await button('返回秘书列表').click();
  await expect(button('进入 '+updatedName)).toBeVisible();
  await button('创建秘书').click();
  await pick(seeded.id).check();
  await expect(button('另建秘书')).toHaveCount(0);
  await expect(button('创建并预估费用')).toHaveCount(0);
  await button('打开已有秘书').click();
  await expect(page.locator('.cs-workspace h1')).toHaveText(updatedName);
  await button('返回秘书列表').click();
  assert.equal((await call('secretaries')).data.length, before+1);
  assert.deepEqual(interactions, []);
  await page.screenshot({ animations:'disabled', path: '.runtime/screenshots/secretaries-1440.png' });
  for (const width of [1280, 1600]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ animations:'disabled', path: `.runtime/screenshots/secretaries-${width}.png` });
  }
  await page.evaluate(() => document.body.setAttribute('data-ds-dark-theme', ''));
  await page.screenshot({ animations:'disabled', path: '.runtime/screenshots/secretaries-dark.png' });
  assert.notEqual(await page.locator('.cs-app').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 255)');
  await noLegacy();
  // Missing roots and archived records must not trigger a build or silently change ownership.
  const records = [
    {...first, id:'no-source', name:'待关联资料', sources:[]},
    {...first, id:'archived', name:'历史归档', sources:[{id:'archive',kind:'archive',title:'合成归档'}]},
    {...first, id:'multi', name:'多会话资料', sources:[seeded,{...other,id:'unlisted'}]},
  ];
  const mockList = url => url.pathname === '/api/cognitive-secretary/secretaries';
  await page.route(mockList, async route=>{
    const real = await route.fetch();
    await route.fulfill({json:[...await real.json(),...records]});
  });
  await button('进入 '+updatedName).click();
  await button('返回秘书列表').click();
  await button('进入 历史归档').click();
  await expect(page.locator('.nb-start')).toContainText('原有资料已保留');
  await expect(button('开始整理')).toHaveCount(0);
  await button('创建秘书').click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await button('进入 多会话资料').click();
  await expect(page.locator('.nb-start')).toContainText('选择要整理的会话');
  await expect(button('开始整理')).toHaveCount(0);
  await button('返回秘书列表').click();
  await button('进入 待关联资料').click();
  const bound = [];
  await page.route(url=>url.pathname==='/api/cognitive-secretary/associate'&&url.searchParams.get('secretaryId')==='no-source', route=>{
    bound.push(route.request().postDataJSON().source.id);
    return route.fulfill({json:{revision:first.revision+1}});
  });
  await page.route(url=>url.pathname==='/api/cognitive-secretary/notebook-status'&&url.searchParams.get('secretaryId')==='no-source', route=>
    route.fulfill({json:{rev:0,follow:false}}));
  await button('关联会话').click();
  const link = page.getByRole('dialog', {name:'关联会话'});
  await link.getByRole('combobox', {name:'筛选工作区'}).click();
  await link.getByRole('option', {name:other.workspace, exact:true}).click();
  await expect(link.getByRole('radio')).toHaveCount(1);
  await link.locator('input[value="'+other.id+'"]').check();
  await link.getByRole('button',{name:'关联会话',exact:true}).click();
  await expect(page.locator('.nb-start')).toContainText(other.title);
  await expect(button('开始整理')).toBeVisible();
  assert.deepEqual(bound,[other.id]);
  await page.unroute(mockList);
  await button('返回秘书列表').click();
  await expect(button('进入 待关联资料')).toHaveCount(0);
  assert.deepEqual(interactions, []);
  // Verify the explicit shortcut once, without allowing this test to start a model.
  const quick = await seedSession(page);
  const starts = [];
  await page.route(url => url.pathname === '/api/cognitive-secretary/notebook-estimate', route =>
    route.fulfill({ json: { segments: 3, low: 0.15, high: 0.32, spent: 0 } }));
  const progress = { rev:0, follow:false, job:{running:true,stage:'read',message:'合成写作进度',total:3,done:1,draft:['试点名额调整']} };
  let showing = false;
  await page.route(url => url.pathname === '/api/cognitive-secretary/notebook-status', route =>
    showing ? route.fulfill({ json:progress }) : route.continue());
  await page.route(url => url.pathname === '/api/cognitive-secretary/notebook-start', route => {
    starts.push(route.request().postDataJSON());
    showing = true;
    return route.fulfill({ json:progress });
  });
  await page.getByRole('button', { name:'创建秘书', exact:true }).click();
  await pick(quick.id).check();
  await expect(dialog).toContainText('按用量计费');
  await expect(dialog.getByLabel('秘书名称', { exact:true })).toHaveValue(quick.title);
  assert.deepEqual(starts, []);
  await dialog.getByRole('button', { name:'创建并预估费用', exact:true }).click();
  const estimate = page.getByRole('dialog',{name:'整理会话'});
  await expect(estimate).toContainText('¥0.15 – ¥0.32');
  assert.deepEqual(starts, []);
  await estimate.getByRole('button',{name:'确认整理'}).click();
  await expect(page.getByRole('status').filter({hasText:'合成写作进度'})).toContainText('试点名额调整');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  assert.deepEqual(starts, [{sourceId:quick.id,mode:'full',authorized:true,budgetYuan:null}]);
  await page.getByRole('button', { name:'返回秘书列表', exact:true }).click();
  showing = false;
  await page.getByRole('button', { name:'进入 '+quick.title, exact:true }).click();
  await expect(page.getByRole('button', { name:'开始整理', exact:true })).toBeVisible();
  assert.equal(starts.length, 1, 'opening the secretary again must not resubmit');
  assert.deepEqual(errors, []);
  assert.deepEqual(interactions, []);
  console.log('PASS hub: sessions, creation consent, preserved object data, conflict-safe settings, no legacy routes, light/dark desktop');
} finally { await browser.close(); }
