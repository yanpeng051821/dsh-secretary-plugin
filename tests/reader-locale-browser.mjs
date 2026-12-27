// Check live host language changes without reloading the sandbox or replacing drafts.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { buildReader } from '../scripts/build-reader.mjs';

const ids=Array.from({length:10},(_,i)=>i+1);
const items=Object.fromEntries(ids.map(id=>[id,{
 id,at:id,day:id<10?'2026-10-01':'未知日期',refs:[id],facts:[],title:'Item '+id,body:'Details '+id
}]));
const first={title:'Demo',batch:1,lead:'Start',items,history:[],support:[],
 main:[{title:'Theme',parts:[{title:'First chapter',ids}]}]};
const second=structuredClone(first);
second.batch=2;
second.items[1].body='New details';
second.items[2].title='An update';
second.synthesis={groups:[{title:'Group',topics:[{title:'目录',questions:[
 {title:'写作',answer:'展开回答\n\n'+'A longer answer. '.repeat(18),ids,refs:[1]},
 {title:'Entry',answer:'A second answer',ids:[10],refs:[10]}
]}]}]};
const source=await buildReader(resolve(import.meta.dirname,'..'));
const payload=JSON.stringify([{name:'Demo',externalLibrary:true,batches:[first,second]}]);
const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL||'chrome'});
try{
 const page=await browser.newPage({viewport:{width:320,height:620}});
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.setDefaultTimeout(3500);
 await page.route('**/*',route=>{
  if(route.request().url()!=='https://reader.invalid/'){errors.push('unexpected request');return route.abort()}
  return route.fulfill({contentType:'text/html',body:'<style>body{margin:0;overflow:hidden}iframe{display:block;border:none;width:100vw;height:100dvh}</style><iframe sandbox="allow-scripts"></iframe>'});
 });
 await page.goto('https://reader.invalid/');
 await page.evaluate(src=>{
  window.events=[];
  const frame=document.querySelector('iframe');
  addEventListener('message',e=>{if(e.source===frame.contentWindow)events.push(e.data)});
  frame.srcdoc=src;
 },source.replace('@@BUNDLE@@',()=>payload));
 const frame=page.frameLocator('iframe'),q=s=>frame.locator(s);
 const post=data=>page.evaluate(data=>document.querySelector('iframe').contentWindow.postMessage(data,'*'),data);
 const send=(command,value)=>post({type:'reader-command',command,value});
 const locale=async language=>{
  await post({type:'notebook-locale',locale:language});
  await expect(q('html')).toHaveAttribute('lang',language==='zh'?'zh-CN':'en');
 };
 const fit=async selectors=>{
  for(const selector of ['.bar','body',...selectors]){
   const delta=await q(selector).evaluate(el=>el.scrollWidth-el.clientWidth);
   assert.ok(delta<=1,selector+' overflow '+delta);
  }
 };
 const click=name=>frame.getByRole('button',{name,exact:true}).click();
 await expect(q('#context')).toHaveText('1 个专题 · 2 条问答');
 await q('body').evaluate(el=>el.ownerDocument.defaultView.postMessage({type:'notebook-locale',locale:'en'},'*'));
 await post({type:'notebook-locale',locale:'invalid'});
 await expect(q('html')).toHaveAttribute('lang','zh-CN');
 await locale('en');
 await expect(q('#context')).toHaveText('1 topic · 2 Q&As');
 await expect(q('#edition option').last()).toHaveText('Latest version · Undated');
 await expect(q('article h1')).toHaveText('目录');
 await expect(q('article')).toContainText('展开回答');
 await click('Show answer');
 await expect(q('[data-syn=answer]')).toHaveAttribute('aria-expanded','true');
 await click('Related (10)');
 await expect(q('.syn-pager')).toContainText('1 / 2');
 await click('Next');
 await locale('zh');
 await expect(q('#listTitle')).toHaveText('关联小节 · 10');
 await expect(q('.syn-pager')).toContainText('2 / 2');
 await locale('en');
 await expect(q('#listTitle')).toHaveText('Related sections · 10');
 await click('Close');
 await click('Hide answer');
 await send('view','time');
 await expect(q('.syn-timeline h2').last()).toHaveText('Undated');
 await expect(q('.syn-event summary').first()).toHaveText('Show answer',{useInnerText:true});
 await send('view','map');
 await expect(q('[data-do=canvas]')).toHaveText('Canvas');
 await q('.syn-tree button').first().click();
 await expect(q('[data-syn=all]')).toHaveText('Full map');
 await fit(['#space']);
 await send('view','note');
 await send('begin');
 const draft=q('[data-prop=answer]').first();
 await expect(draft).toHaveAttribute('aria-label','Answer 1');
 await draft.fill('**未保存**');
 await draft.evaluate(e=>e.setSelectionRange(2,5));
 await locale('zh');
 await expect(draft).toHaveValue('**未保存**');
 assert.deepEqual(await draft.evaluate(e=>[e.selectionStart,e.selectionEnd]),[2,5]);
 await expect(draft).toHaveAttribute('placeholder','回答 1');
 await locale('en');
 await expect(q('.md-tools [aria-label=Bold]').first()).toBeVisible();
 await click('Preview');
 await expect(q('.md-rendered strong').first()).toHaveText('未保存');
 await fit(['#space','.md-bar']);
 await send('discard');
 await send('search');
 await expect(q('#q')).toHaveAttribute('placeholder','Search topics, Q&A, text or #ID');
 await q('#q').fill('nonexistent');
 await expect(q('#matches')).toHaveText('No matches found');
 await click('Close search');
 await send('documents',{batch:1,files:[{name:'标题.md',id:'doc',text:'预览',version:0,ids:[1],format:'md'}]});
 await send('library');
 await expect(q('#fileTitle')).toHaveText('Documents · 1');
 await q('#fileBody .attachment').click();
 await click('Edit document');
 const paper=q('#fileBody textarea');
 await paper.fill('修改');
 await locale('zh');
 await locale('en');
 await expect(paper).toHaveValue('修改');
 await expect(q('#fileTitle')).toHaveText('标题.md');
 await fit(['#papers','#paperFoot','#paperEditor']);
 await click('Cancel');
 await fit(['#paperFoot']);
 await click('Discard changes');
 await click('Close document');
 await send('review');
 await expect(q('#review-title')).toHaveText('Source updates');
 await fit(['#review','.review-head','.review-actions']);
 await locale('zh');
 await expect(q('#review select option').first()).toContainText('调整');
 await locale('en');
 await expect(q('#review select option').first()).toContainText('Changed');
 await click('Close changes');
 await q('#edition').selectOption('0');
 await expect(q('#context')).toHaveText('1 theme · 10 sections');
 await send('view','map');
 await expect(q('#tools')).toContainText('Collapse all');
 await fit([]);
 await send('view','time');
 await expect(q('article h1')).toHaveText('Discussion timeline');
 await expect(q('article')).toContainText('Undated');
 await page.setViewportSize({width:1360,height:820});
 await locale('zh');
 await expect(q('article h1')).toHaveText('讨论时间线');
 await locale('en');
 await expect(q('article h1')).toHaveText('Discussion timeline');
 await fit(['#space']);
 await q('#edition').selectOption('1');
 await send('view','note');
 await expect(q('article h1')).toHaveText('目录');
 await fit(['#space']);
 assert.deepEqual(errors,[]);
 assert.equal(await page.evaluate(()=>events.some(e=>['reader-save','reader-review-save','reader-document-save'].includes(e.type))),false);
 console.log('Reader locale, drafts, search, versions and compact layouts passed.');
}finally{await browser.close()}
