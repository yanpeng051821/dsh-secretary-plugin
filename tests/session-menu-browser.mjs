// Only run with the isolated synthetic DSH host. No model actions or real sessions.
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { seedSession } from './browser-source-fixture.mjs';

const url = new URL(process.env.SECRETARY_TEST_URL);
assert.ok(url.hostname === '127.0.0.1' && url.port && !['3081','3083','3084','3085','55551'].includes(url.port));
const browser = await chromium.launch({ channel:'chrome', headless:true });
try {
  const page = await browser.newPage({ viewport:{width:1400,height:920} });
  const button = name => page.getByRole('button', {name, exact:true});
  const starts = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route(target => ['/api/cognitive-secretary/notebook-start','/api/cognitive-secretary/create'].includes(target.pathname), route => {
    starts.push(new URL(route.request().url()).pathname);
    return route.abort();
  });
  async function settleHost() {
    await button('秘书').waitFor();
    // The DSH welcome dialog can mount after the sidebar.
    await button('继续').waitFor({timeout:1500}).catch(()=>{});
    if (await button('继续').isVisible()) await button('继续').click();
    await page.keyboard.press('Escape');
  }
  await page.goto(url.href);
  await settleHost();
  const source = await seedSession(page);
  await page.reload({waitUntil:'domcontentloaded'});
  await settleHost();

  const row = page.locator('[data-row-key="session:' + source.id + '"]');
  await page.getByText(source.workspace, {exact:true}).waitFor();
  if (!await row.isVisible()) await page.getByText(source.workspace, {exact:true}).click();
  await row.waitFor();
  async function verifyPicker() {
    await page.getByRole('menuitem', {name:'整理为笔记',exact:true}).click();
    const dialog = page.getByRole('dialog',{name:'创建秘书'});
    await expect(dialog.getByLabel('秘书名称',{exact:true})).toHaveValue(source.title);
    await expect(dialog).toContainText(source.workspace);
    await expect(dialog.getByText(/更多选项|对象建模|旧版工作区/)).toHaveCount(0);
    await expect(dialog.getByRole('button',{name:'创建并预估费用'})).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  }
  await row.click({button:'right'});
  await verifyPicker();
  // The Secretary list is now already mounted. A second menu action should still work.
  await row.click({button:'right'});
  await verifyPicker();
  await row.click();
  await button('更多操作').first().click();
  await verifyPicker();
  assert.deepEqual(starts, []);
  assert.deepEqual(errors, []);
  console.log('PASS session-menu: native row, mounted hub, conversation header, no creation or model call');
} finally { await browser.close(); }
