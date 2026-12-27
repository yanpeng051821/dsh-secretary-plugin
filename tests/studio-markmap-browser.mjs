// No host or live DSH session required. Exercise the same opaque-origin frame and shell as the plugin.
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { studioSource } from '../src/notebook-studios.mjs';

const probe = '</script><img src="https://probe.invalid/x" onerror="window.compromised=true"> ![pic](https://probe.invalid)';
const doc = { title:'图录设计与印刷', lead:'这次只核对印刷前的方案。', main:[], items:{} };
let id=0;
for (const [work, parts] of [
  ['设计打样', ['封面配色','图版顺序','样张复核']],
  ['印刷验收', ['纸张选型','印刷交付','成本核算']],
  ['更正记录', ['第二次校样','装订方式']],
]) {
  const parent={title:work,parts:[]};
  doc.main.push(parent);
  for (const part of parts) {
    const ids=[];
    for (const action of ['目标','结论']) {
      id++;
      ids.push(id);
      doc.items[id]={id, title:part+'的'+action, day:'2026-09-01', body:id===2?'正文含有唯一关键词与 '+probe:part+'需要单独核对，已保留上次反馈。'};
    }
    parent.parts.push({title:part,ids});
  }
}
const initial=studioSource(doc);
const result=await build({bundle:true,format:'iife',write:false,minify:true,platform:'browser',target:'es2022',
  stdin:{resolveDir:process.cwd(),contents:"import {start} from './src/studio-shell.mjs'; import {mount} from './src/studio-markmap.mjs'; start(mount)"}});
const js=result.outputFiles[0].text;
assert.doesNotMatch(js,/<\/script/i);
const hash=createHash('sha256').update(js).digest('base64');
const html=`<!doctype html><html><head><meta charset=utf-8>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'">
<style>body,html,#editor{width:100%;height:100%;margin:0}</style></head><body><main id="editor"></main>
<script>${js}</script></body></html>`;
const browser=await chromium.launch(existsSync(chromium.executablePath())?{}:{channel:'chrome'});
try {
  const context=await browser.newContext({ viewport:{width:1180,height:720},acceptDownloads:true });
  const page=await context.newPage();
  const errors=[], requests=[];
  page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
  page.on('console',m=>{if(m.type()==='error') console.error(m.text());});
  await context.route('**/*',r=>{requests.push(r.request().url());return r.abort();});
  const origin='http://127.0.0.1:41991/test';
  await page.route(origin,r=>r.fulfill({contentType:'text/html',body:'<!doctype html><style>html,body,iframe{width:100%;height:100%;border:0;margin:0}</style>'}));
  await page.goto(origin);
  await page.evaluate(({html,initial})=>{
    const frame=document.createElement('iframe');
    frame.setAttribute('sandbox','allow-scripts allow-downloads');
    window.draft=null;
    window.addEventListener('message',e=>{
      const {kind,draft}=e.data;
      if (kind==='studio-mounted') frame.contentWindow.postMessage({kind:'studio-load',...initial,draft:window.draft},'*');
      else if (kind==='studio-save') window.draft=draft;
      else if (kind==='studio-restore') window.draft=null;
      else window.statusCode=kind;
    });
    frame.srcdoc=html;
    document.body.append(frame);
  },{html,initial});
  const frame=page.frameLocator('iframe');
  const click=action=>frame.locator('[data-act="'+action+'"]:visible').first().click({timeout:3000});
  const source=frame.locator('textarea'), titles=frame.locator('.mmlabel');
  const screenshot=async name=>{
    if (!process.env.STUDIO_SCREENSHOTS) return;
    await page.waitForTimeout(410);
    await page.screenshot({path:join(process.env.STUDIO_SCREENSHOTS,name+'.png')});
  };
  await expect.poll(()=>page.evaluate(()=>window.statusCode)).toEqual('studio-ready');
  await expect(titles).toHaveCount(12);
  await expect(source).toBeHidden();
  const heading=frame.getByRole('textbox',{name:'标题 4',exact:true});
  await expect(heading).toBeVisible();
  await screenshot('map');
  await heading.fill('更新的目标');
  await expect(titles.filter({hasText:'更新的目标'})).toHaveCount(1);
  await click('undo');
  await expect(heading).toHaveValue(/封面配色的目标/);
  await heading.fill('编号_a1 [归档] <保留>');
  await expect(titles.filter({hasText:'编号_a1 [归档] <保留>'})).toHaveCount(1);
  await click('undo');
  await expect(heading).toHaveValue(/封面配色的目标/);
  await click('sourceMode');
  await expect(source).toHaveValue(/唯一关键词/);
  await click('sourceMode');
  await click('level');
  await click('depth-1');
  await expect(titles).toHaveCount(4);
  await click('find');
  await frame.locator('input[type=search]').fill('唯一关键词');
  await expect(frame.locator('mark')).toHaveText('唯一关键词');
  await screenshot('search');
  await click('clearFind');
  await click('editHere');
  await expect(source).toBeVisible();
  assert.match(await source.evaluate(t=>t.value.slice(t.selectionStart,t.selectionEnd)),/封面配色的结论/);
  await source.fill((await source.inputValue()).replace('封面配色的结论','调整后的封面'));
  await expect(titles.filter({hasText:'调整后的封面'})).toHaveCount(1);
  await click('undo');
  await expect(titles.filter({hasText:'调整后的封面'})).toHaveCount(0);
  await click('redo');
  await expect(titles.filter({hasText:'调整后的封面'})).toHaveCount(1);
  await screenshot('editor');
  await click('close');
  await click('style');await click('theme-2');
  await click('style');await click('palette-1');
  await click('style');await click('spacing-2');
  await click('level');await click('depth-6');
  await expect(titles).toHaveCount(28);
  await screenshot('all');
  await click('plus');
  await click('fit');
  await page.evaluate(()=>{const f=document.querySelector('iframe');window.statusCode='';f.srcdoc=f.srcdoc+' ';});
  await expect.poll(()=>page.evaluate(()=>window.statusCode)).toEqual('studio-ready');
  await expect(titles.filter({hasText:'调整后的封面'})).toHaveCount(1);
  for (const ext of ['md','svg','html']) {
    await click('export');
    const pending=page.waitForEvent('download',{timeout:3000});
    await click(ext);
    const download=await pending;
    assert.equal(download.suggestedFilename().split('.').at(-1),ext);
    const text=await readFile(await download.path(),'utf8');
    assert.ok(text.includes('调整后的封面'));
    assert.ok(!text.includes('<img'));
    if (ext==='svg') {
      assert.equal(await page.evaluate(s=>!!new DOMParser().parseFromString(s,'image/svg+xml').querySelector('parsererror'),text),false);
    }
    if (ext==='html') {
      const offline=await page.context().newPage();
      await offline.setContent(text);
      assert.equal(await offline.locator('script,img').count(),0);
      await expect(offline.locator('article')).toContainText('唯一关键词');
      await offline.close();
    }
  }
  await click('more');await click('restore');await click('confirm');
  await expect.poll(()=>page.evaluate(()=>window.draft)).toBeNull();
  await page.setViewportSize({width:412,height:680});
  await page.evaluate(()=>{const f=document.querySelector('iframe');window.statusCode='';f.srcdoc=f.srcdoc+' ';});
  await expect.poll(()=>page.evaluate(()=>window.statusCode)).toEqual('studio-ready');
  await expect(titles).toHaveCount(4);
  await screenshot('mobile');
  await click('edit');
  await click('sourceMode');
  await expect(source).not.toHaveValue(/调整后的封面/);
  await source.fill('# 新地图\n### 空层');
  await expect(frame.locator('[role=alert]')).toBeVisible();
  await source.fill('# 新地图\n## '+probe);
  await expect(frame.locator('[role=alert]')).toBeHidden();
  assert.equal(await frame.locator('img').count(),0);
  assert.deepEqual(requests,[]);
  assert.deepEqual(errors,[]);
  console.log('Markmap studio offline browser checks passed.');
} finally { await browser.close(); }
