// Run in the production sandboxed reader, with synthetic editions and a controllable
// host acknowledgement. Delayed responses are intentional to test in-flight guards.
import assert from 'node:assert/strict';
import {join, resolve} from 'node:path';
import {chromium, expect} from '@playwright/test';
import {buildReader} from '../scripts/build-reader.mjs';

const marker = '</script><img data-probe src="/no-request">';
const row = (id,title,body) => ({
  id, title, body, day:'2026-12-03', at:id, refs:[id], facts:[{day:'2026-12-03', refs:[id], body}],
});
const base = {
  batch:1, title:'北馆预约试点', lead:'北馆试点，南馆暂不参与。', support:[], history:[],
  main:[{title:'北馆',parts:[{title:'预约规则',ids:[12,14,16]}]}],
  items:{12:row(12,'南馆安排','南馆暂不参与。'),14:row(14,'首周名额','本周开放 30 个名额，17 人到场。下周计划改为 24 个，系统设置还没改。'),16:row(16,'开放时间','下周一上午开放。')},
  reviewedIds:[],reviewVersion:0,editVersion:0,
};
const latest = structuredClone(base);
latest.items[14].body='本周开放 20 个名额，17 人到场。下周计划改为 24 个，系统设置还没改。';
latest.items[14].facts=[{day:'2026-12-03',refs:[14],body:'20 个名额中，17 人到场。'},{day:'2026-12-03',refs:[19],body:'下周拟开放 24 个名额。'}];
latest.items[18]=row(18,'补充说明',marker);
latest.items[116]={...latest.items[16],id:116};
delete latest.items[16];
latest.main[0].parts=[{title:'预约规则',ids:[12,14,18]},{title:'开放时间',ids:[116]}];
latest.batch=2;
// Legacy checkmarks must not affect the updates list.
latest.reviewedIds=[12,14];
// The removed section's id was reused for an unrelated entry in the new edition.
base.items[18]={...row(18,'临时通知','仅在旧版保留的通知。'),at:17,refs:[17]};
base.main[0].parts[0].ids.push(18);
latest.reviewVersion=3;
latest.editVersion=1;
const book={name:'预约试点',topic:'预约试点',batches:[base,latest],full:base,initialView:'note'};
const template=await buildReader(resolve(import.meta.dirname,'..'));
const reader=template.replace('@@BUNDLE@@',()=>JSON.stringify([book]).replaceAll('<','\\u003c'));
const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL||'chrome'});
try{
  const page=await browser.newPage({viewport:{width:1180,height:824}});
  page.setDefaultTimeout(3500);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const button=(root,name)=>root.getByRole('button',{name,exact:true});
  const screen=async name=>{
    if(process.env.REVIEW_SHOTS)await page.locator('iframe').screenshot({animations:'disabled',path:join(process.env.REVIEW_SHOTS,name+'.png')});
  };
  await page.route('**/*',route=>{
    if(route.request().url()!=='https://notebook.invalid/'){errors.push('unexpected request');return route.abort();}
    return route.fulfill({contentType:'text/html',body:'<style>body{margin:0}iframe{border:0;width:100vw;height:100vh}</style><iframe sandbox="allow-scripts"></iframe>'});
  });
  await page.goto('https://notebook.invalid/');
  await page.evaluate(src=>{
    window.events=[];
    const frame=document.querySelector('iframe');
    window.addEventListener('message',e=>{if(e.source===frame.contentWindow)window.events.push(e.data);});
    frame.srcdoc=src;
  },reader);
  const send=(command,value)=>page.evaluate(([command,value])=>{
    document.querySelector('iframe').contentWindow.postMessage({type:'reader-command',command,value},'*');
  },[command,value]);
  const messages=type=>page.evaluate(type=>window.events.filter(e=>e.type===type),type);
  const last=async type=>(await messages(type)).at(-1);
  const f=page.frameLocator('iframe'),box=f.locator('#review'),body=box.locator('#review-content');
  await expect(f.locator('article h1')).toHaveText(base.title);
  assert.deepEqual((await last('cs-notebook-batch')).review,{changed:4});
  await send('review');
  await expect(box).toBeVisible();
  await expect(box.locator('h3')).toHaveText('首周名额');
  await expect(box.locator('nav button').first()).toContainText('调整');
  await expect(box.locator('[data-update]')).toHaveCount(4);
  await expect(box).not.toContainText('已核对');
  await expect(box).not.toContainText('南馆安排');
  await expect(box.locator('.facts')).not.toHaveAttribute('open','');
  await expect(box.locator('.review-diff')).toHaveAttribute('open','');
  await expect(box.locator('.review-diff del')).toHaveText('30');
  await expect(box.locator('.review-prose mark')).toHaveText('20');
  await expect(box.locator('.facts')).toContainText('17 人到场');
  await screen('review');
  await box.locator('.review-diff summary').click();
  await screen('compare');
  await button(box,'版本对照').click();
  await expect(f.locator('#list')).toBeVisible();
  await expect(f.locator('#list .move .visit')).toContainText('开放时间');
  await expect(f.locator('#list .move [data-old]')).toHaveAttribute('data-id','16');
  await expect(f.locator('#list .row [data-old]')).toContainText(['临时通知']);
  await page.keyboard.press('Escape');
  await expect(f.locator('#list')).toBeHidden();
  await expect(box).toBeVisible();
  await body.locator('.facts summary').click();
  await button(body.locator('.facts'),'#14').click();
  await expect.poll(async()=>(await last('cs-notebook-proof'))?.n).toBe(14);
  assert.equal((await last('cs-notebook-proof')).batch,1);
  await button(box,'下一处').click();
  await expect(body).toContainText(marker);
  await expect(f.locator('[data-probe]')).toHaveCount(0);
  await expect(button(box,'恢复上版')).toHaveCount(0);
  await page.keyboard.press('ArrowLeft');
  await expect(box.locator('h3')).toHaveText('首周名额');
  await box.locator('[data-kind="移入"]').click();
  await expect(body.locator('.review-diff')).toContainText('预约规则');
  await expect(button(box,'恢复上版')).toHaveCount(0);
  await box.locator('[data-kind="移除"]').click();
  await expect(body).toContainText('仅在旧版保留的通知。');
  await expect(button(box,'修改')).toHaveCount(0);
  await expect(button(box,'恢复上版')).toHaveCount(0);
  await button(box,'查看上一版').click();
  await expect(f.locator('article section.active')).toContainText('临时通知');
  await f.locator('#edition').selectOption('1');
  await send('review');
  await button(box,'恢复上版').click();
  await expect(body.getByLabel('小节正文')).toHaveValue(base.items[14].body);
  assert.equal((await messages('reader-review-save')).length,0);
  await button(box,'取消').click();
  await button(box,'放弃修改').click();
  await expect(body.locator('.review-prose')).toContainText(latest.items[14].body);
  await button(box,'修改').click();
  const text=body.getByLabel('小节正文');
  await body.getByLabel('小节标题').press('Enter');
  await expect(text).toBeFocused();
  await text.fill('');
  await button(box,'保存修改').click();
  await expect(box.getByRole('alert')).toContainText('正文不能为空');
  assert.equal((await messages('reader-review-save')).length,0);
  const next='本周开放 20 个名额，17 人到场。下周计划开放 24 个，系统设置尚未调整。';
  await text.fill(next);
  await screen('edit');
  await page.keyboard.press('Escape');
  await expect(button(box,'继续编辑')).toBeVisible();
  await button(box,'继续编辑').click();
  await expect(text).toHaveValue(next);
  await text.press('Control+s');
  await expect.poll(async()=>(await last('reader-review-save'))?.version).toBe(1);
  const patch=await last('reader-review-save');
  assert.equal(patch.reviewVersion,3);
  assert.deepEqual(patch.changes,[{kind:'item',id:14,body:next}]);
  await page.keyboard.press('Escape');
  await expect(box).toBeVisible();
  await send('review-failed','在其他窗口修改过');
  await expect(box.getByRole('alert')).toHaveText('在其他窗口修改过');
  await expect(text).toHaveValue(next);
  await button(box,'保存修改').click();
  const saved=structuredClone(latest);
  Object.assign(saved,{reviewVersion:7,editVersion:2,edited:true});
  saved.items[14].body=next;
  await send('review-saved',saved);
  await expect(body.locator('.review-prose')).toContainText(next);
  await expect(box.locator('[data-update]')).toHaveCount(4);
  await button(box,'在笔记中查看').click();
  await expect(box).toBeHidden();
  await expect(f.locator('article section.active')).toContainText(next);
  // The reader adapts to the iframe, including a narrow pane inside the desktop app.
  await page.locator('iframe').evaluate(el=>{el.style.width='356px';el.style.height='640px'});
  await page.evaluate(()=>document.querySelector('iframe').contentWindow.postMessage({kind:'notebook-theme',values:{
    '--dsw-alias-label-primary':'#eee','--dsw-alias-label-secondary':'#bbb','--dsw-alias-bg-layer-1':'#232327',
    '--dsw-alias-label-primary-foreground':'#121212','--dsw-alias-border-l2':'#ffffff18',
    '--dsw-alias-bg-base':'#1b1b20','--dsw-alias-bg-skeleton':'#ffffff0e'}},'*'));
  await send('review');
  await expect(box.locator('select')).toBeVisible();
  await expect(body.locator('.review-prose mark').first()).toHaveText('20');
  assert.ok(!(await body.locator('.review-prose mark').allTextContents()).join('').includes('17'));
  await screen('mobile');
  const overflow=await box.evaluate(el=>[el,...el.querySelectorAll('.review-main,.review-actions,#review-content,.review-head')].filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>n.className));
  assert.deepEqual(overflow,[]);
  await box.locator('select').selectOption('1');
  await expect(body).toContainText(marker);
  await button(box,'修改').click();
  await text.fill('未保存');
  await send('review');
  await button(box,'放弃修改').click();
  await expect(box).toBeHidden();
  await send('review');
  await expect(body).toContainText(next);
  await page.keyboard.press('Escape');
  await expect(box).toBeHidden();
  for(const batch of ['0','-1']){
    await f.locator('#edition').selectOption(batch);
    await expect.poll(async()=>(await last('cs-notebook-batch'))?.batch).toBe(Number(batch));
    await send('review');
    await expect(box).toBeHidden();
    assert.equal((await last('cs-notebook-batch')).review.changed,0);
  }
  assert.equal((await messages('reader-review')).length,0);
  // Editing a long note should follow the modified section into the map.
  // An invalid title must also be reachable after switching to the timeline.
  await send('begin');
  await f.getByLabel('小节正文').nth(2).fill('延迟到下午开放。');
  await send('view','map');
  await expect(f.locator('#detail .body-field')).toHaveValue('延迟到下午开放。');
  await send('view','note');
  await f.getByLabel('笔记标题').fill('');
  await send('view','time');
  await expect(f.locator('.time .writing-page')).toBeVisible();
  await send('save');
  await expect(f.getByLabel('笔记标题')).toBeFocused();
  assert.equal((await last('reader-problem')).message,'请填写单行标题。');
  await send('discard');
  await expect(f.locator('article h1')).toHaveText(base.title);
  await expect(f.locator('article')).not.toContainText('延迟到下午开放。');
  // Restoring the only visible update is a draft until the parent confirms.
  // The other sections, directory, evidence, and history must not be written.
  const single=structuredClone(base);
  single.batch=2;
  single.editVersion=9;
  single.reviewVersion=4;
  Object.assign(single.items[14],{day:'2026-12-04',title:'开放情况',body:'首周暂停。'});
  const fixture={...book,batches:[base,single]};
  const one=template.replace('@@BUNDLE@@',()=>JSON.stringify([fixture]).replaceAll('<','\\u003c'));
  await page.locator('iframe').evaluate((frame,src)=>{
    frame.removeAttribute('style'); window.events=[]; frame.srcdoc=src;
  },one);
  await expect.poll(async()=>(await last('cs-notebook-batch'))?.review.changed).toBe(1);
  await send('review');
  await expect(box.locator('.review-head')).toContainText('调整');
  await expect(box.locator('nav[aria-label=更新内容]')).toHaveCount(0);
  await expect(box.locator('select')).toHaveCount(0);
  await screen('single');
  await button(box,'恢复上版').click();
  const {day,title,body:before}=base.items[14];
  await expect(body.getByLabel('日期')).toHaveValue(day);
  await expect(body.getByLabel('小节标题')).toHaveValue(title);
  await expect(text).toHaveValue(before);
  assert.equal((await messages('reader-review-save')).length,0);
  await button(box,'保存修改').click();
  await expect.poll(async()=>(await last('reader-review-save'))?.version).toBe(9);
  assert.deepEqual((await last('reader-review-save')).changes,[{kind:'item',id:14,day,title,body:before}]);
  await expect(box).toBeVisible();
  await send('review-saved',{...single,items:base.items,editVersion:10,edited:true});
  await expect(box).toBeHidden();
  await expect.poll(async()=>(await last('cs-notebook-batch'))?.review.changed).toBe(0);
  await expect(f.locator('article')).toContainText(before);
  assert.equal((await messages('reader-review-save')).length,1);
  assert.deepEqual(errors,[]);
  console.log('查看更新离线验证通过。已验证版本对照、证据、移入与移除、恢复、修改和失败重试、键盘、窄屏与脚本隔离。');
}finally{await browser.close();}
