// Exercise the actual sandbox and postMessage boundary without a DSH process.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { buildReader } from '../scripts/build-reader.mjs';

const template=await buildReader(resolve(import.meta.dirname,'..'));
const marker='</script><img data-probe src="https://probe.invalid/image">';
const code='if (x < 5 && y > 2) return "[sample](path)";';
const text=['## 试点计划','正文 **重点** _变化_ ~~旧版~~ `env_key`','- 甲','- 乙','',
  '1. 预约','2. 取书','','> 复查记录','','---','~~~js',code,'~~~','',
  '| 日期 | 馆名 | 值班 | 责任人 | 时长 | 备注 |','|---|---|---|---|---|---|','| 周五 | 北馆 | 是 | A | 30 | 延长 |','',
  marker,'![图片](https://probe.invalid/x)','[参考](https://probe.invalid/x)',
  '**/Users/private-name/example.md**','〔本地文件〕 〔地址〕'].join('\n');
const file={id:'doc-1',name:'试点记录.md',format:'md',ids:[1,1],version:0,text};
const first={title:'馆内预约',batch:1,lead:'导读',items:{
  1:{id:1,title:'服务范围',body:'保留原文。\n另起一行。',day:'2026-10-02',at:1,refs:[2],facts:[]}
},history:[],support:[],main:[{title:'读者服务',parts:[{title:'预约',ids:[1]}]}]};
const latest={...first,batch:2,docFiles:[{name:'记录.csv',text:'时间,时长\n下午,30',ids:[1]}],
  synthesis:{groups:[{title:'服务',topics:[{title:'开放时间',questions:[
    {title:'何时开放？',answer:text,ids:[1],refs:[1]},
  ]}]}]}};
const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL||'chrome'});
try {
  const page=await browser.newPage({viewport:{width:1320,height:850}});
  page.setDefaultTimeout(4000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',r=>{
    if(r.request().url()!=='https://test.invalid/'){errors.push('unexpected request');return r.abort();}
    return r.fulfill({contentType:'text/html',body:'<style>body{margin:0}iframe{width:100vw;height:calc(100vh - 100px);border:0}</style><iframe sandbox="allow-scripts"></iframe>'});
  });
  await page.goto('https://test.invalid/');
  const payload=JSON.stringify([{name:'图书馆试点',externalLibrary:true,batches:[first,latest]}]).replaceAll('<','\\u003c');
  await page.evaluate(src=>{
    window.events=[];
    const f=document.querySelector('iframe');
    window.addEventListener('message',e=>{if(e.source===f.contentWindow)events.push(e.data);});
    f.srcdoc=src;
  },template.replace('@@BUNDLE@@',()=>payload));
  const send=(command,value)=>page.evaluate(payload=>document.querySelector('iframe').contentWindow.postMessage(payload,'*'),{type:'reader-command',command,value});
  const last=type=>page.evaluate(t=>events.findLast(e=>e.type==='reader-document-'+t),type);
  const f=page.frameLocator('iframe'),q=s=>f.locator(s),modal=q('#papers');
  const click=name=>modal.getByRole('button',{name,exact:true}).click();
  const fit=async()=>{
    for(const selector of ['#space','#papers','#fileBody','.bar']){
      assert(await q(selector).evaluate(el=>el.scrollWidth<=el.clientWidth+1),selector+' overflow');
    }
  };
  const checkFormatting=async root=>{
    for(const tag of ['h5','strong','em','s','p code','ol','ul','blockquote','hr','table']){
      await expect(root.locator(tag).first()).toBeVisible();
    }
    await expect(root.locator('pre code')).toHaveText(code);
    await expect(root.locator('h1,h2,h3,h4,a,img,script,[data-probe]')).toHaveCount(0);
    await expect(root).not.toContainText('private-name');
    await expect(root).toContainText('已隐去的地址');
  };
  await expect(q('#syn-question-0')).toBeVisible();
  await expect(q('#docs')).toBeHidden();
  await q('[data-syn=answer]').click();
  await checkFormatting(q('#syn-question-0 .reader-md'));
  await send('library');
  await expect(modal).toContainText('正在加载');
  await send('documents',{batch:0,files:[file]});
  await expect(modal).toContainText('正在加载');
  await send('documents',{batch:1,files:[file]});
  await expect(q('#fileTitle')).toHaveText('文档库 · 2 份');
  await click('记录.csv');
  await expect(modal.locator('td').last()).toHaveText('30');
  await expect(modal.locator('[data-do=editPaper]')).toHaveCount(0);
  await click('返回文档库');
  await click(file.name);
  await checkFormatting(q('#fileBody .reader-md'));
  await page.setViewportSize({width:320,height:800});
  await fit();
  await click('编辑文稿');
  const draft=modal.getByRole('textbox',{name:'文稿正文'});
  await expect(draft).toHaveValue(text);
  await draft.fill('延长开放时段');
  await draft.selectText();
  await click('加粗');
  await expect(draft).toHaveValue('**延长开放时段**');
  await click('预览文稿');
  await expect(modal.locator('strong')).toHaveText('延长开放时段');
  await fit();
  await expect.poll(()=>last('state')).toMatchObject({open:true,dirty:true,waiting:false});
  await send('view','time');
  await click('返回文档库');
  await expect(modal).toContainText('未保存');
  await click('继续编辑');
  await expect(draft).toHaveValue('**延长开放时段**');
  await draft.press('Control+s');
  const body='**延长开放时段**';
  await expect.poll(()=>last('save')).toMatchObject({batch:1,id:file.id,version:0,text:body});
  await expect.poll(()=>last('state')).toMatchObject({waiting:true});
  await page.keyboard.press('Escape');
  await expect(modal).toBeVisible();
  await send('document-result',{batch:0,id:file.id,text:'错误回调',version:1});
  await send('document-result',{batch:1,id:'other',text:'错误回调',version:1});
  await send('document-result',{batch:1,id:file.id,issue:'保存失败，请重试'});
  await expect(modal).toContainText('保存失败');
  await expect(draft).toHaveValue(body);
  await click('保存副本');
  await send('document-result',{batch:1,id:file.id,text:body,version:1});
  await expect(modal.locator('strong')).toHaveText('延长开放时段');
  await expect.poll(()=>last('state')).toMatchObject({dirty:false,waiting:false});
  await click('关闭文稿');
  await expect.poll(()=>last('state')).toMatchObject({open:false});
  await page.setViewportSize({width:1320,height:850});
  await expect(q('#syn-question-0 .attachment')).toHaveCount(2);
  await q('[data-syn=answer]').click();
  await expect(q('#syn-question-0 .attachments')).toBeHidden();
  await q('[data-syn=answer]').click();
  await expect(q('#syn-question-0 .attachments')).toBeVisible();
  await q('#syn-question-0 .attachment').filter({hasText:file.name}).click();
  await expect(modal).toContainText('延长开放时段');
  await click('编辑文稿');
  await draft.fill('超'.repeat(500001));
  await click('保存副本');
  await expect(modal).toContainText('超过 50 万字符');
  await draft.fill('不应保存');
  await page.keyboard.press('Escape');
  await click('放弃修改');
  await expect(modal).toBeHidden();
  await send('search');
  await q('#q').fill('延长开放时段');
  await q('#matches [data-file]').click();
  await expect(modal).toContainText('延长开放时段');
  await click('关闭文稿');
  await send('view','time');
  await expect(q('.syn-event .attachments')).toBeHidden();
  await q('.syn-event details summary').click();
  await expect(q('.syn-event .attachments')).toBeVisible();
  await checkFormatting(q('.syn-event details .reader-md'));
  await expect(q('.syn-event .attachment')).toHaveCount(2);
  await q('#edition').selectOption('0');
  await send('view','note');
  await expect(q('.prose-block p')).toHaveCount(2);
  await send('documents',{batch:0,files:[]});
  await send('library');
  await expect(q('#fileTitle')).toHaveText('文档库 · 0 份');
  await expect(modal).toContainText('还没有文稿');
  assert.ok((await modal.boundingBox()).height<255);
  const books=Array.from({length:25},(_,n)=>({...file,name:'试点'+n+'.md',id:'id'+n,text:'## 记录\n\n正文\n\n'.repeat(80)}));
  await send('documents',{batch:0,files:books});
  await click('试点23.md');
  const pencil=modal.locator('[data-do=editPaper]');
  await expect(pencil).toHaveText('');
  await expect(pencil).toHaveCSS('border-top-width','0px');
  await q('#fileBody').evaluate(el=>el.scrollTop=el.scrollHeight);
  const ratio=el=>el.scrollTop/(el.scrollHeight-el.clientHeight);
  await pencil.click();
  assert.ok(await draft.evaluate(ratio)>.9);
  await click('预览文稿');
  assert.ok(await q('#fileBody').evaluate(ratio)>.9);
  await click('返回文档库');
  await expect(modal.getByRole('button',{name:'试点23.md'})).toBeFocused();
  await expect(modal.getByRole('button',{name:'试点23.md'})).toBeInViewport();
  await click('关闭文稿');
  await send('local');
  await expect(modal).toContainText('选择文件');
  await q('#filePick').setInputFiles({name:'试读.markdown',mimeType:'text/markdown',buffer:Buffer.from('# 文件')});
  await click('编辑文稿');
  await draft.fill('本机修改');
  await click('下载副本');
  await expect.poll(()=>last('download')).toMatchObject({batch:0,name:'试读.md',text:'本机修改'});
  assert.equal((await last('save')).batch,1);
  await click('关闭文稿');
  assert.deepEqual(errors,[]);
  console.log('文档库、正文格式、来源隔离、窄屏、保存与重试、快捷键、搜索和本机下载通过。');
} finally {await browser.close();}
