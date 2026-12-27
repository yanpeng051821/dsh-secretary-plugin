// No running DSH, credentials or external requests. Exercise the production
// sandbox, with the same parent commands as SessionNotebook.
import assert from 'node:assert/strict';
import { resolve, join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { buildReader } from '../scripts/build-reader.mjs';

const marker='</script><img data-probe src="https://probe.invalid">';
const title='图书馆预约试点与服务优化';
const doc={batch:2,title,lead:'北馆试点，南馆暂不参与。',main:[],items:{},history:[],support:[],edited:true};
const groups=[];
const topics=[
  ['读者服务','预约与入场','证件与授权','离馆与续约'],
  ['场馆运营','开放时间','场地与分区','现场工作人员'],
  ['统计与复盘','预约记录','到场率与取消率','读者反馈'],
  ['改进计划','北馆预约规则','分馆之间的协作','未来活动'],
];
let id=0;
for(const [group,...names] of topics){
  const g={title:group,topics:[]},w={title:group,parts:[]};
  groups.push(g);doc.main.push(w);
  for(const name of names){
    const t={title:name,questions:[]},p={title:name,ids:[]};
    g.topics.push(t);w.parts.push(p);
    for(const topic of ['适用范围','本次调整','改进依据','下一步安排']){
      const ids=[];
      for(let i=0;i<10;i++){
        id++;
        ids.push(id);p.ids.push(id);
        doc.items[id]={id,at:id,title:'记录 '+id,body:'关于'+name+'的记录 '+id,refs:[id+1000],day:'2026-10-02',facts:[]};
      }
      t.questions.push({title:name+'的'+topic+'是什么？',answer:'试点保留原有的预约规则，调整开放时间前需先统计不同分馆的使用情况。',ids,refs:ids.slice(0,2)});
    }
  }
}
// A question may span several dates, be missing a date, or have a date earlier
// than the first question in the topic list.
doc.items[1].day='2026-10-05';
doc.items[2].day='2026-10-01';
for(let i=11;i<=20;i++)doc.items[i].day='未知日期';
const earlier=structuredClone(doc);
earlier.batch=1;earlier.edited=false;earlier.items[1].body='早期方案';
doc.synthesis={groups};
groups[0].topics[0].questions[1].answer+=marker;
groups[3].topics[2].title+=marker;
const long='分馆需先核对预约流水，再按日期对比入场人数。'.repeat(14)+'结尾是核对结果。';
groups[0].topics[0].questions[3].answer=long;
groups[1].topics[0].questions[2].answer=long;
// A source section also matches. The reader should open the final answer first.
doc.items[1].body+='。结尾是核对结果。';
const reader=await buildReader(resolve(import.meta.dirname,'..'));
const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL||'chrome'});
try {
 const errors=[];
 const page=await browser.newPage({viewport:{width:1360,height:840}});
 page.setDefaultTimeout(4000);
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',r=>{
   if(r.request().url()!=='https://test.invalid/'){errors.push('unexpected request');return r.abort();}
   return r.fulfill({contentType:'text/html',body:'<style>body{margin:0}iframe{border:0;width:100vw;height:100vh}</style><iframe sandbox="allow-scripts"></iframe>'});
 });
 await page.goto('https://test.invalid/');
 await page.evaluate(src=>{
   window.events=[];
   const frame=document.querySelector('iframe');
   addEventListener('message',e=>{if(e.source===frame.contentWindow)events.push(e.data);});
   frame.srcdoc=src;
 },reader.replace('@@BUNDLE@@',()=>JSON.stringify([{name:title,batches:[earlier,doc]}]).replaceAll('<','\\u003c')));
 const post=data=>page.evaluate(payload=>document.querySelector('iframe').contentWindow.postMessage(payload,'*'),data);
 const send=(command,value)=>post({type:'reader-command',command,value});
 const f=page.frameLocator('iframe'),q=s=>f.locator(s),button=name=>f.getByRole('button',{name,exact:true});
 const shot=async name=>{
   if(process.env.SYNTHESIS_SHOTS)await page.locator('iframe').screenshot({path:join(process.env.SYNTHESIS_SHOTS,name+'.png')});
 };
 const fit=async()=>{
   for(const selector of ['body','#space','.bar']){
     assert.equal(await q(selector).evaluate(el=>el.scrollWidth<=el.clientWidth+1),true,selector+' overflow');
   }
 };
 await expect(q('.syn-index button')).toHaveCount(12);
 const back=q('#back-to-notes');
 await expect(q('#reading-mode')).toHaveCount(0);
 await expect(button('归纳')).toHaveCount(0);
 await expect(button('原笔记')).toHaveCount(0);
 await expect(back).toBeHidden();
 await expect(back).toHaveCount(0);
 await expect(q('article h1')).toHaveText('预约与入场');
 await expect(q('article section')).toHaveCount(4);
 await expect(q('article section').nth(1)).toContainText(marker);
 await expect(q('[data-probe]')).toHaveCount(0);
 await expect(q('article')).not.toContainText('结尾是核对结果。');
 await button('展开回答').click();
 await expect(q('article')).toContainText('结尾是核对结果。');
 await button('收起回答').click();
 await expect(q('article')).not.toContainText('结尾是核对结果。');
 await fit();await shot('note');
 await send('view','map');
 await expect(q('.syn-edges path')).toHaveCount(16);
 await expect(q('.syn-tree button')).toHaveCount(12);
 await fit();await shot('map');
 await button('自由画布').click();
 await expect.poll(()=>page.evaluate(()=>events.at(-1).type)).toBe('cs-notebook-edit');
 await q('.syn-tree button').first().click();
 await expect(q('.syn-tree button')).toHaveCount(4);
 await button('全篇导图').click();
 await q('.syn-tree button').nth(3).click();
 await q('.syn-tree button').nth(2).click();
 await expect(q('article h1')).toHaveText('开放时间');
 await expect(q('#syn-question-2')).toBeFocused();
 await expect(q('#syn-question-2')).toContainText('结尾是核对结果。');
 await q('#syn-question-2 [data-syn=refs]').click();
 await expect(q('.syn-sources>button')).toHaveCount(2);
 await expect(q('.syn-pager')).toHaveCount(0);
 await q('.syn-sources>button').last().click();
 await expect(q('.syn-evidence h3')).toHaveText('记录 142');
 await expect(q('#space .syn-note')).toBeVisible();
 await expect(q('#chapters')).toHaveCount(0);
 await button('#1142').click();
 await expect.poll(()=>page.evaluate(()=>events.at(-1).n)).toBe(1142);
 await button('返回列表').click();
 await expect(q('.syn-sources>button').last()).toBeFocused();
 await button('关闭').click();
 await expect(q('article h1')).toHaveText('开放时间');
 await expect(q('#syn-question-2 [data-syn=refs]')).toBeFocused();
 await expect(q('#syn-question-2')).toContainText('结尾是核对结果。');
 // The list scrolls between a fixed heading and footer, even on a short final page.
 const pageLayout=()=>q('#list').evaluate(box=>{
   const rect=selector=>box.querySelector(selector).getBoundingClientRect();
   const title=rect('.between'),rows=rect('.syn-sources'),footer=rect('.syn-pager'),counter=rect('.syn-pager span');
   const dialog=box.getBoundingClientRect();
   return {
     contained:dialog.top>=0&&dialog.bottom<=innerHeight&&box.scrollWidth<=box.clientWidth,
     separated:title.bottom<=rows.top&&rows.bottom<=footer.top&&footer.bottom===dialog.bottom,
     centered:Math.abs(counter.left+counter.right-dialog.left-dialog.right)<2,
     title:title.top,footer:footer.top
   };
 });
 for(const viewport of [{width:1360,height:840},{width:320,height:700}]){
   await page.setViewportSize(viewport);
   await q('#syn-question-2 [data-syn=related]').click();
   await expect(q('.syn-pager span')).toHaveText('1 / 2');
   await expect(button('上一页')).toBeDisabled();
   const first=await pageLayout();
   assert(first.contained&&first.separated&&first.centered);
   await shot('sources-'+viewport.width);
   assert(await q('.syn-sources').evaluate(el=>{el.scrollTop=el.scrollHeight;return el.scrollTop>0;}));
   assert.deepEqual(await pageLayout(),first);
   await button('下一页').click();
   await expect(q('.syn-sources>button')).toHaveCount(2);
   await expect(q('.syn-pager span')).toHaveText('2 / 2');
   await expect(button('下一页')).toBeDisabled();
   await expect(button('上一页')).toBeFocused();
   assert.deepEqual(await pageLayout(),first);
   await q('.syn-sources>button').last().click();
   await expect(q('.syn-pager')).toHaveCount(0);
   await button('返回列表').click();
   await expect(q('.syn-pager span')).toHaveText('2 / 2');
   await expect(q('.syn-sources>button').last()).toBeFocused();
   assert.deepEqual(await pageLayout(),first);
   await button('上一页').click();
   await expect(q('.syn-sources>button')).toHaveCount(8);
   await expect(button('下一页')).toBeFocused();
   assert.equal(await q('.syn-sources').evaluate(el=>el.scrollTop),0);
   await page.keyboard.press('Escape');
   await expect(q('#list')).toBeHidden();
   await expect(q('#syn-question-2 [data-syn=related]')).toBeFocused();
 }
 await page.setViewportSize({width:1360,height:840});
 await q('#syn-question-2 [data-syn=related]').click();
 await q('.syn-sources>button').first().click();
 await expect(q('.syn-evidence h3')).toHaveText('记录 141');
 await expect(q('#syn-question-2')).toBeVisible();
 await send('view','map');
 await expect(q('.syn-tree')).toBeVisible();
 await expect(back).toBeHidden();
 await send('view','time');
 const events=q('.syn-event');
 await expect(events).toHaveCount(48);
 await expect(q('.line')).toHaveCount(0);
 await expect(q('#context')).toHaveText('12 个专题 · 48 条问答');
 await expect(q('.syn-timeline h2')).toHaveText(['2026-10-01','2026-10-02','未知日期']);
 await expect(events.first()).toContainText('至 2026-10-05');
 await expect(events.last()).toContainText('预约与入场的本次调整');
 await expect(q('[data-probe]')).toHaveCount(0);
 await events.first().locator('[data-syn=refs]').click();
 await q('.syn-sources>button').first().click();
 await expect(q('.syn-evidence h3')).toHaveText('记录 1');
 await button('关闭').click();
 await expect(q('.syn-timeline')).toBeVisible();
 await q('.syn-days button').last().click();
 await expect(q('#syn-day-2')).toBeFocused();
 await events.last().locator('[data-syn=hit]').click();
 await expect(q('#syn-question-1')).toBeFocused();
 await expect(q('article h1')).toHaveText('预约与入场');
 await send('records'); // Obsolete commands cannot reopen the draft.
 await send('begin');
 await expect(q('.syn-editor')).toBeVisible();
 await expect(q('.syn-editor [data-address="q0-0-1"][data-prop=answer]')).toHaveValue(groups[0].topics[0].questions[1].answer);
 const target=q('.syn-editor [data-address="q0-0-1"][data-prop=answer]');
 await target.fill('核对记录');
 await target.selectText();
 await q('.md-bar [aria-label=加粗]').click();
 await expect(target).toHaveValue('**核对记录**');
 await target.fill('**核对记录**\n\n- 下周复查\n- `结果`');
 await button('预览').click();
 await expect(q('.md-rendered strong').filter({hasText:'核对记录'})).toBeVisible();
 await expect(q('.md-rendered li code').filter({hasText:'结果'})).toBeVisible();
 await button('Markdown').click();
 await expect(target).toHaveValue('**核对记录**\n\n- 下周复查\n- `结果`');
 await target.fill('  ');
 await q('.syn-editor .syn-index button').nth(3).click();
 await q('[data-address="t1-0"]').fill('新标题');
 await send('save');
 await expect(q('[data-address="q0-0-1"][data-prop=answer]')).toBeFocused();
 await q('[data-address="q0-0-1"][data-prop=answer]').fill('核对后的回答');
 await send('save');
 await expect.poll(()=>page.evaluate(()=>window.events.at(-1).changes)).toEqual([
   {kind:'question',index:0,topic:0,question:1,answer:'核对后的回答'},
   {kind:'topic',index:1,topic:0,title:'新标题'},
 ]);
 await send('failed');
 await send('discard');
 await expect(q('.syn-note')).toBeVisible();
 await send('review');
 await expect(q('#review')).toBeVisible();
 await expect(q('[data-do=modify-review]')).toHaveCount(0);
 await q('[data-do=review-jump]').click();
 await expect(q('#syn-question-0')).toBeVisible();
 await expect(q('#l1.active')).toHaveCount(0);
 await send('search');
 await q('#q').fill('结尾是核对结果');
 await expect(q('#matches button').first()).toContainText('预约与入场的下一步安排');
 await q('#matches button').first().click();
 await expect(q('#search')).toBeHidden();
 await expect(q('article h1')).toHaveText('预约与入场');
 await expect(q('#syn-question-3')).toBeFocused();
 await expect(q('#syn-question-3')).toContainText('结尾是核对结果。');
 await send('search');
 await q('#q').fill('开放时间的改进依据');
 await q('#matches button').first().click();
 await expect(q('article h1')).toHaveText('开放时间');
 await expect(q('#syn-question-2')).toBeFocused();
 await send('search');
 await q('#q').fill('#1023');
 await q('#matches button').first().click();
 await expect(q('.syn-evidence h3')).toHaveText('记录 23');
 await expect(button('#1023')).toBeVisible();
 await button('关闭').click();
 await send('search');
 await q('#q').fill('关于预约与入场的记录 23');
 await q('#matches button').first().click();
 await expect(q('.syn-evidence h3')).toHaveText('记录 23');
 await button('关闭').click();
 await expect(q('.syn-note')).toBeVisible();
 await expect(q('#chapters')).toHaveCount(0);
 await send('view','time');
 await expect(events).toHaveCount(48);
 await fit();await shot('time');
 await send('view','note');
 await expect(q('.syn-note')).toBeVisible();
 await q('#edition').selectOption('0');
 await expect(back).toBeHidden();
 await expect(q('article')).toContainText('早期方案');
 await q('#edition').selectOption('1');
 await expect(q('article h1')).toHaveText('预约与入场');
 await expect(back).toBeHidden();
 await post({kind:'notebook-theme',values:{'--dsw-alias-bg-base':'#17181b','--dsw-alias-bg-layer-1':'#1c2026',
   '--dsw-alias-label-primary':'#f3f5f7','--dsw-alias-label-primary-foreground':'#1c2026','--dsw-alias-label-secondary':'#bec2cc',
   '--dsw-alias-border-l2':'#343841','--dsw-alias-bg-skeleton':'#ffffff15'}});
 for(const width of [885,390,320]){
   await page.setViewportSize({width,height:700});
   if(width<800){
     await button('专题目录').click();
     await q('#list .syn-index button').last().click();
     await expect(q('article h1')).toContainText(marker);
     await q('#syn-question-0 [data-syn=refs]').click();
     await q('.syn-sources>button').first().click();
     await expect(q('.syn-evidence')).toBeVisible();
     await fit();
     await button('关闭').click();
     await expect(q('#syn-question-0 [data-syn=refs]')).toBeFocused();
   }
   await fit();await shot('note-'+width);
   await send('view','time');
   await expect(events).toHaveCount(48);
   if(width<800){
     await button('讨论日期').click();
     await q('#list .syn-days button').last().click();
     await expect(q('#syn-day-2')).toBeFocused();
   }
   await fit();await shot('time-'+width);
   await send('begin');
   await expect(q('.syn-editor')).toBeVisible();
   await fit();
   await send('discard');
   await expect(events).toHaveCount(48);
   await send('view','map');
   await expect(q('.syn-tree')).toBeVisible();
   await fit();await shot('map-'+width);
   await q('.syn-tree button').first().click();
   await fit();
   await button('全篇导图').click();
   await send('view','note');
   await expect(q('.syn-note')).toBeVisible();
 }
 // The smallest valid edition can yield just one direction and one question.
 const small=structuredClone(doc);
 small.synthesis.groups=[{title:'读者服务',topics:[{title:'单专题',questions:[
   {title:'预约人数有变化吗？',answer:'还需核对。',refs:[1],ids:Object.values(small.items).map(x=>x.id)}
 ]}]}];
 const input=JSON.stringify([{name:title,initialView:'map',batches:[small]}]).replaceAll('<','\\u003c');
 await page.setViewportSize({width:1200,height:750});
 await page.evaluate(src=>{document.querySelector('iframe').srcdoc=src;},reader.replace('@@BUNDLE@@',()=>input));
 await expect(q('.syn-one button')).toHaveText('单专题1 条问答');
 await q('.syn-one button').click();
 await expect(q('.syn-one button')).toHaveText('预约人数有变化吗？');
 await q('.syn-one button').press('Enter');
 await expect(q('#syn-question-0')).toBeFocused();
 await button('依据 1 节').click();
 await q('.syn-sources>button').click();
 await expect(q('.syn-evidence h3')).toHaveText('记录 1');
 await button('关闭').click();
 await expect(q('#syn-question-0 [data-syn=refs]')).toBeFocused();
 // Repeated keyboard activation keeps the chosen direction until the last page.
 await page.setViewportSize({width:320,height:460});
 await q('#syn-question-0 [data-syn=related]').press('Enter');
 await button('下一页').press('Enter');
 await expect(button('下一页')).toBeFocused();
 await page.keyboard.press('Enter');
 await expect(q('.syn-pager span')).toHaveText('3 / 60');
 await page.keyboard.press('Escape');
 await page.setViewportSize({width:1200,height:750});
 // One chapter keeps the original reader. A manually edited lead takes
 // priority, and a conclusion identical to the body should not be repeated.
 const single={title:'单节',batch:1,items:{1:doc.items[1]},lead:'原导读',history:[],support:[],
   main:[{title:'读者服务',parts:[{title:'预约',ids:[1]}]}],
   finalReview:{answer:'本次暂缓变更。'+marker,refs:[1]}};
 const few=structuredClone(single);
 few.title='单章多节';few.batch=2;few.items[2]=doc.items[2];
 few.main[0].parts[0].ids.push(2);
 few.finalReview={answer:'尚未调整开放时间。',refs:[1,2]};
 const author={...few,batch:3,lead:'手工导读',edited:true,editedFields:['lead']};
 const repeated={...single,batch:4,finalReview:{answer:single.items[1].body,refs:[1]}};
 const shortInput=JSON.stringify([{name:title,batches:[single,few,author,repeated]}]).replaceAll('<','\\u003c');
 await page.evaluate(src=>{document.querySelector('iframe').srcdoc=src;},reader.replace('@@BUNDLE@@',()=>shortInput));
 await expect(q('article h1')).toHaveText('单节');
 await expect(q('.syn-conclusion')).toHaveCount(0);
 await expect(q('article p')).toHaveText([single.items[1].body]);
 await expect(back).toBeHidden();
 await q('#edition').selectOption('0');
 await expect(q('.syn-conclusion')).toBeVisible();
 await expect(q('.syn-conclusion p')).toHaveText(single.finalReview.answer);
 await expect(q('[data-probe]')).toHaveCount(0);
 await send('view','map');
 await expect(q('.node.root')).toBeVisible();
 await expect(q('.node.root .map-summary')).toHaveText(single.finalReview.answer);
 await q('.node.root').click();
 await expect(q('#list .syn-conclusion')).toContainText(single.finalReview.answer);
 await button('关闭').click();
 await expect(q('.syn-tree')).toHaveCount(0);
 await send('view','time');
 await expect(q('.syn-conclusion')).toContainText(single.finalReview.answer);
 await send('begin');
 await expect(q('textarea[data-address=conclusion]')).toHaveValue(single.finalReview.answer);
 await expect(q('textarea[data-prop=lead]')).toHaveCount(0);
 await send('discard');
 await send('search');
 await q('#q').fill('原导读');
 await expect(q('#matches button')).toHaveCount(0);
 await q('#q').fill('本次暂缓');
 await q('#matches button').first().click();
 await expect(q('#space.note .syn-conclusion')).toBeVisible();
 await send('view','note');
 await q('#edition').selectOption('1');
 await expect(q('.lead p')).toHaveText(few.finalReview.answer);
 await expect(q('article')).not.toContainText('原导读');
 await q('.lead [data-id="2"]').click();
 await expect(q('#l2.active')).toBeVisible();
 await q('#edition').selectOption('2');
 await expect(q('.lead:not(.syn-conclusion) p')).toHaveText('手工导读');
 await expect(q('.syn-conclusion p')).toHaveText(few.finalReview.answer);
 await send('begin');
 await expect(q('textarea[data-prop="lead"]')).toHaveValue('手工导读');
 await send('discard');
 await expect(q('.lead:not(.syn-conclusion) p')).toHaveText('手工导读');
 await page.setViewportSize({width:320,height:620});
 await fit();
 assert.deepEqual(errors,[]);
 console.log('最终笔记、专题导图、答案搜索、引用往返、编辑与审阅、旧版兼容、窄屏和脚本隔离通过。');
} finally {await browser.close();}
