// Exercise both production iframe bundles with synthetic data and no host.
import { buildStudio } from '../scripts/build-studios.mjs';
import { mkdtemp, readFile, mkdir, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve,join } from 'node:path';
import { existsSync } from 'node:fs';
import { chromium,expect } from '@playwright/test';
import assert from 'node:assert/strict';

const scratch=await mkdtemp(join(tmpdir(),'dsh-studio-locale-'));
const tree={data:{text:'新主题',note:'关闭',tag:['默认']},children:[
  {data:{text:'Note',note:'Edit',associativeLineTargets:['next'],associativeLineText:{next:'Link'}}},
  {data:{uid:'next',text:'More'}}
]};
const markdown='# 新主题\n\n## Note\n\n## More';
let browser;
try {
  await symlink(resolve(import.meta.dirname,'../src'),join(scratch,'src'),'dir');
  await mkdir(join(scratch,'dist'));
  browser=await chromium.launch(existsSync(chromium.executablePath())?{}:{channel:'chrome'});
  const page=await browser.newPage({viewport:{width:1240,height:710}});
  page.setDefaultTimeout(3500);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',r=>{errors.push('unexpected request');return r.abort();});
  const site='http://127.0.0.1:41992/test';
  await page.route(site,r=>r.fulfill({contentType:'text/html',body:'<!doctype html><style>html,body,iframe{border:none;width:100%;height:100%;margin:0}</style><iframe sandbox="allow-scripts"></iframe>'}));
  const frame=page.frameLocator('iframe');
  const act=key=>frame.locator('[data-act="'+key+'"]').first();
  const button=name=>frame.getByRole('button',{name,exact:true});
  const language=async locale=>{
    await page.evaluate(locale=>document.querySelector('iframe').contentWindow.postMessage({type:'notebook-locale',locale},'*'),locale);
    await expect(frame.locator('html')).toHaveAttribute('lang',locale==='en'?'en':'zh-CN');
  };
  async function load(mode,english=false){
    await buildStudio(scratch,mode);
    const html=await readFile(join(scratch,'dist/studio-'+mode+'.html'),'utf8');
    await page.goto(site);
    await page.evaluate(({html,tree,markdown,english})=>{
      const f=document.querySelector('iframe');
      window.saves=[];
      addEventListener('message',({source,data})=>{
        if(source!==f.contentWindow)return;
        if(data.kind==='studio-mounted'){
          if(english)source.postMessage({type:'notebook-locale',locale:'en'},'*');
          source.postMessage({kind:'studio-load',tree,markdown},'*');
        }
        if(data.kind==='studio-ready')window.ready=true;
        if(data.kind==='studio-save')window.saves.push(data.draft);
      });
      f.srcdoc=html;
    },{html,tree,markdown,english});
    await page.waitForFunction(()=>window.ready);
  }
  async function checkUI(selector){
    const result=await frame.locator(selector).evaluateAll(list=>list.flatMap(el=>{
      const values=[el.innerText,...Array.from(el.querySelectorAll('[title],[aria-label],[placeholder]')).flatMap(n=>[
        n.getAttribute('aria-label'),n.getAttribute('title'),n.getAttribute('placeholder')])];
      return values.filter(v=>/\p{Script=Han}/u.test(v??''));
    }));
    assert.deepEqual(result,[],selector);
  }
  async function checkWidth(selector){
    for(const width of [320,390,531,560,661,680,740,781,980,1111,1150]){
      await page.setViewportSize({width,height:710});
      const overflow=await frame.locator(selector).evaluateAll(els=>els.map(e=>e.scrollWidth-e.clientWidth));
      assert.ok(overflow.every(x=>x<=1),selector+' '+width+'px '+overflow.join(','));
    }
  }
  await load('simple');
  await expect(button('布局与主题')).toBeVisible();
  // A message from another frame or the iframe itself must not change its locale.
  await frame.locator('body').evaluate(()=>window.postMessage({type:'notebook-locale',locale:'en'},'*'));
  await page.evaluate(()=>document.querySelector('iframe').contentWindow.postMessage({type:'notebook-locale',locale:'fr'},'*'));
  await expect(frame.locator('html')).toHaveAttribute('lang','zh-CN');
  await button('布局与主题').click();
  await language('en');
  await expect(button('Right tree')).toBeVisible();
  await checkUI('.s-tools,.s-view,.s-menu,.s-find,.s-tip');
  for(const name of ['Node','Links','Style','Markers','File','Levels']){
    await button(name).click();
    await checkUI('.s-menu');
  }
  await button('Shortcuts').click();
  await checkUI('dialog');
  await button('Got it').click();
  await frame.locator('.smm-node-note').first().click();
  const note=frame.locator('dialog .s-body');
  await expect(note).toHaveValue('关闭');
  await note.fill('标题 · 关闭 · Note');
  await note.evaluate(e=>e.setSelectionRange(2,5));
  await language('zh');
  await expect(button('应用')).toBeVisible();
  await language('en');
  await checkUI('dialog');
  await expect(note).toHaveValue('标题 · 关闭 · Note');
  assert.deepEqual(await note.evaluate(e=>[e.selectionStart,e.selectionEnd]),[2,5]);
  await expect(frame.locator('.s-heading')).toHaveValue('新主题');
  await expect(frame.locator('.s-tags input')).toHaveValue('默认');
  assert.deepEqual(await page.evaluate(()=>window.saves),[]);
  await button('Apply').click();
  await page.waitForFunction(()=>window.saves.at(-1)?.root.data.note==='标题 · 关闭 · Note');
  assert.equal(await page.evaluate(()=>window.saves.at(-1).palette),'默认');
  await button('Find titles').click();
  await frame.locator('.s-find input').fill('Note');
  await expect(frame.locator('.s-find small')).toHaveText('1 / 1');
  await language('zh');
  await expect(frame.locator('.s-find small')).toHaveText('1 / 1');
  await button('关闭查找').click();
  const link=frame.locator('.s-canvas text').getByText('Link',{exact:true}).first();
  await link.dispatchEvent('dblclick');
  await language('en');
  await expect(frame.locator('.associative-line-text-edit-warp')).toHaveText('Link');
  await page.keyboard.press('Enter');
  await expect(link).toHaveText('Link');
  await checkWidth('.s-tools,.s-view');

  await load('markmap',true);
  await expect(button('Full text')).toBeVisible();
  await checkUI('.mmbar,.mmeditbar,.mmfoot,.mmfinder,.mmzoom,dialog');
  for(const action of ['level','style','export','more']){
    await act(action).click();
    await checkUI('.mmpop');
  }
  await language('zh');
  await expect(act('restore')).toHaveText('恢复原稿…');
  await act('more').click();
  const first=frame.locator('.mmrow input').first();
  await first.fill('查找');
  await language('en');
  await expect(first).toHaveValue('查找');
  await expect(first).toHaveAttribute('title','查找');
  await act('sourceMode').click();
  const source=frame.locator('.mmsource');
  const content=await source.inputValue();
  assert.ok(content.includes('查找')&&content.includes('关闭'));
  await source.fill('# 查找\n### Note');
  await expect(frame.locator('.mmerror')).toContainText('Line 2');
  const saves=await page.evaluate(()=>window.saves.length);
  await language('zh');
  await expect(frame.locator('.mmerror')).toContainText('第 2 行');
  await language('en');
  assert.equal(await page.evaluate(()=>window.saves.length),saves);
  await act('undo').click();
  await expect(source).toHaveValue(content);
  await checkWidth('.mmbar,.mmeditbar,.mmfoot');
  assert.deepEqual(errors,[]);
  console.log('Canvas and Markdown locale checks passed.');
}finally{
  await browser?.close();
  await rm(scratch,{recursive:true,force:true});
}
