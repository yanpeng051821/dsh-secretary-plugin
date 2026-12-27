import { buildStudio } from '../scripts/build-studios.mjs';
import { mkdtemp, readFile, mkdir, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve,join } from 'node:path';
import { existsSync } from 'node:fs';
import { chromium,expect } from '@playwright/test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
const scratch=await mkdtemp(join(tmpdir(),'dsh-simple-'));
let browser;
try {
  await symlink(resolve(import.meta.dirname,'../src'),join(scratch,'src'),'dir');
  await mkdir(join(scratch,'dist'));
  await buildStudio(scratch,'simple');
  const html=await readFile(join(scratch,'dist/studio-simple.html'),'utf8');
  let seq=0;
  function node(text,children=[]){
    return {data:{text,uid:'test-'+(++seq),note:'核对'+text},children};
  }
  const names=['前期筹备','资料准备','现场执行','效果复盘'];
  const tree=node('研讨会的准备与实施',names.map(label=>node(label,Array.from({length:8},(_,i)=>
    node(label+'要点'+(i+1),[node(label+'原稿'+(i+1))])))));
  const longNote='从第一行开始阅读。\n\n'+('核对参会名单和日程，确认各个环节的负责人。\n'.repeat(50))+'最后一项。';
  tree.children[0].data.note=longNote;
  browser=await chromium.launch(existsSync(chromium.executablePath())?{executablePath:chromium.executablePath()}:{channel:'chrome'});
  const page=await browser.newPage({viewport:{width:1070,height:660},acceptDownloads:true});
  page.setDefaultTimeout(4500);
  const errors=[],requests=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
  await page.route(/^https?:/u,r=>{requests.push(r.request().url());return r.abort();});
  const site='http://127.0.0.1:41992/test';
  await page.route(site,r=>r.fulfill({contentType:'text/html',body:'<!doctype html><style>html,body,iframe{border:none;width:100%;height:100%;margin:0}</style>'}));
  await page.goto(site);
  await page.evaluate(({html,tree})=>{
    const frame=document.createElement('iframe');
    frame.setAttribute('sandbox','allow-scripts allow-downloads');
    window.saved=null;window.times=0;
    window.addEventListener('message',e=>{
      if(e.source!==frame.contentWindow||e.origin!=='null')return;
      if(e.data.kind==='studio-mounted')frame.contentWindow.postMessage({kind:'studio-load',tree,draft:window.saved},'*');
      if(e.data.kind==='studio-save'){window.saved=e.data.draft;window.times++;}
      if(e.data.kind==='studio-restore'){window.saved=null;window.restored=true;}
    });
    frame.srcdoc=html;
    document.body.append(frame);
  },{html,tree});
  const frame=page.frameLocator('iframe');
  const button=name=>frame.getByRole('button',{name,exact:true});
  const click=name=>button(name).click();
  const title=s=>frame.locator('.smm-text-node-wrap').getByText(s,{exact:true}).first();
  const saved=()=>page.evaluate(()=>window.saved);
  await expect(frame.locator('.smm-node')).toHaveCount(5);
  await page.waitForTimeout(210);
  assert.equal(await saved(),null);
  assert.equal(await button('100%').innerText(),'100%');
  const details=frame.getByRole('dialog',{name:'节点内容'});
  const body=details.getByRole('textbox',{name:'备注'});
  const heading=details.getByRole('textbox',{name:'标题'});
  const labels=details.getByRole('textbox',{name:/标签/});
  const noteIcon=title('前期筹备').locator('xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," smm-node ")][1]').locator('.smm-node-note');
  const inside=async()=>assert.ok(await details.evaluate(d=>{
    const r=d.getBoundingClientRect();
    return r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&
      d.scrollWidth===d.clientWidth&&d.scrollHeight===d.clientHeight;
  }));
  await expect(noteIcon).toBeVisible();
  assert.ok((await noteIcon.boundingBox()).width>=22);
  await noteIcon.click();
  await expect(body).toHaveValue(longNote);
  await expect(body).toBeFocused();
  await expect(heading).toHaveValue('前期筹备');
  assert.ok(await body.evaluate(t=>t.scrollTop===0&&t.selectionStart===0&&t.scrollHeight>t.clientHeight));
  await inside();
  const original=await body.boundingBox();
  assert.ok(original.width>=650&&original.height>330);
  await body.fill(longNote+'未保存');
  await click('放大编辑区');
  const large=await body.boundingBox();
  assert.ok(large.width>original.width&&large.height>original.height);
  await expect(body).toHaveValue(longNote+'未保存');
  await click('还原编辑区');
  await heading.fill('长标题'.repeat(40));
  await labels.fill('测试，标签');
  for(const [width,height] of [[390,620],[320,440],[650,320]]){
    await page.locator('iframe').evaluate((el,[w,h])=>{
      el.style.width=w+'px';el.style.height=h+'px';
    },[width,height]);
    await inside();
    assert.ok((await body.boundingBox()).height>=90);
    await expect(details.getByRole('button',{name:'应用'})).toBeInViewport();
  }
  await page.locator('iframe').evaluate(el=>el.removeAttribute('style'));
  await click('取消');
  await expect(details).toBeHidden();
  await title('前期筹备').click();
  await click('备注');
  await expect(heading).toHaveValue('前期筹备');
  await expect(body).toHaveValue(longNote);
  await expect(labels).toHaveValue('');
  assert.equal(await body.evaluate(t=>t.scrollTop),0);
  assert.equal(await saved(),null);
  const unsafe='<img src="https://example.invalid/image" onerror="window.fired=1">';
  await body.fill(unsafe);
  await labels.fill('议程，材料');
  await click('应用');
  await expect.poll(async()=>(await saved())?.root.children[0].data.note).toBe(unsafe);
  await expect.poll(async()=>(await saved())?.root.children[0].data.tag).toEqual(['议程','材料']);
  await click('备注');
  await expect(body).toHaveValue(unsafe);
  await expect(labels).toHaveValue('议程，材料');
  await page.keyboard.press('Escape');
  await expect(details).toBeHidden();
  await click('样式');await click('文字颜色 红');
  await click('标记');await click('优先级图标 1');
  await click('关系');await click('关联线');await title('资料准备').click();
  await expect.poll(async()=>(await saved())?.root.children[0].data.associativeLineTargets).toHaveLength(1);
  const first=(await saved()).root.children[0];
  assert.equal(first.data.color,'#a43b34');
  assert.deepEqual(first.data.icon,['priority_1']);
  await click('搜索标题');await frame.locator('.s-find input').fill('原稿4');
  await expect(frame.locator('.s-find small')).toHaveText('1 / 4');
  await expect(title('前期筹备原稿4')).toBeVisible();
  await click('关闭查找');
  await title('前期筹备原稿4').click();
  await click('子主题');
  await expect(frame.locator('[contenteditable=true]:visible')).toHaveCount(1);
  await page.keyboard.insertText('新任务');
  await page.keyboard.press('Enter');
  await expect(title('新任务')).toBeVisible();
  await page.waitForTimeout(150);
  await click('撤销');await click('重做');
  await expect(title('新任务')).toBeVisible();
  await click('收起');await expect(frame.locator('.smm-node')).toHaveCount(5);
  await click('布局与主题');await click('靛青');
  await click('布局与主题');
  const layouts=frame.locator('.s-layouts');
  await expect(layouts.locator('button')).toHaveCount(12);
  await expect(layouts.locator('[aria-pressed=true]')).toHaveText('逻辑结构图');
  const previews=await layouts.locator('button > svg[aria-hidden=true]').evaluateAll(nodes=>nodes.map(n=>n.outerHTML));
  assert.equal(new Set(previews).size,12);
  // DSH resizes the editor frame in place as panels open and close.
  const hostFrame=page.locator('iframe');
  await hostFrame.evaluate(el=>{el.style.width='390px';el.style.height='540px';});
  await expect.poll(()=>layouts.evaluate(el=>innerWidth===390&&el.getBoundingClientRect().right<=innerWidth)).toBe(true);
  await hostFrame.evaluate(el=>{el.style.width='';el.style.height='';});
  await expect.poll(()=>layouts.evaluate(el=>innerWidth===1070&&el.getBoundingClientRect().bottom<=innerHeight)).toBe(true);
  await click('思维导图');
  await expect.poll(async()=>(await saved()).layout).toBe('mindMap');
  assert.equal((await saved()).palette,'靛青');
  await click('小地图');
  await expect.poll(()=>frame.locator('.s-mini img').evaluate(el=>el.naturalWidth)).toBeGreaterThan(0);
  const times=await page.evaluate(()=>window.times);
  await page.evaluate(()=>{const f=document.querySelector('iframe');f.srcdoc=f.srcdoc;});
  await expect(frame.locator('.smm-node')).toHaveCount(5);
  await page.waitForTimeout(220);
  assert.equal(await page.evaluate(()=>window.times),times);
  const files={};
  for(const type of ['可编辑源文件','思维导图','带备注的大纲','缩进标题','矢量图','图片','文档']) {
    await click('文件');
    const [event]=await Promise.all([page.waitForEvent('download'),click(type)]);
    const buf=await readFile(await event.path());
    assert(buf.length>80);
    files[event.suggestedFilename().split('.').at(-1)]=buf;
  }
  assert.deepEqual(Object.keys(files),['smm','xmind','md','txt','svg','png','pdf']);
  const zip=await JSZip.loadAsync(files.xmind,{checkCRC32:true});
  const sheet=JSON.parse(await zip.file('content.json').async('string'))[0];
  assert.equal(sheet.relationships.length,1);
  assert.equal(sheet.rootTopic.children.attached[0].notes.plain.content,unsafe);
  assert.ok(files.md.toString().includes('新任务'));
  assert.ok(files.pdf.toString('latin1').startsWith('%PDF'));
  async function importFile(name,buffer) {
    await frame.locator('input[type=file]').setInputFiles({name,buffer,mimeType:'application/octet-stream'});
    await click('导入');
  }
  await importFile('演示.xmind',files.xmind);
  await expect.poll(async()=>(await saved()).layout).toBe('logicalStructure');
  // Balanced SVG title lines must not become a wider, free-floating editor.
  const longTitle='Python服务开发调研与example-platform实践';
  const outline=node(longTitle,[node('服务与用户',[node('从入门到接手服务',[node('第一步如何真正实际开始改造这个服务，需要做哪些事情？')])])]);
  delete outline.data.note;
  await importFile('换行.smm',Buffer.from(JSON.stringify(outline)));
  await expect.poll(async()=>(await saved()).root.data.text).toBe(longTitle);
  await click('展开');
  await expect(frame.locator('.smm-node')).toHaveCount(4);
  const editor=frame.locator('.smm-node-edit-wrap');
  async function aligned(){
    await expect(editor).toBeVisible();
    await expect.poll(()=>editor.evaluate(box=>{
      const label=document.querySelector('.smm-node g[opacity="0"] .smm-text-node-wrap');
      if(!label)return false;
      const node=label.closest('.smm-node');
      const bounds=node.querySelector('.smm-node-shape').getBoundingClientRect();
      const r=box.getBoundingClientRect();
      return r.width>0&&r.left>=bounds.left-.5&&r.right<=bounds.right+.5&&
        r.top>=bounds.top-.5&&r.bottom<=bounds.bottom+.5&&
        box.scrollWidth<=box.clientWidth+1&&box.scrollHeight<=box.clientHeight+1;
    })).toBe(true);
  }
  for (const prefix of ['Python','服务与用户','从入门','第一步']){
    const target=frame.locator('.smm-node').filter({hasText:prefix}).first();
    await target.locator('.smm-text-node-wrap').first().dblclick();
    await aligned();
    await page.keyboard.press('Enter');
    await expect(editor).toBeHidden();
  }
  await click('缩小');
  await frame.locator('.smm-node').filter({hasText:'Python'}).first().locator('.smm-text-node-wrap').first().dblclick();
  await aligned();
  await page.keyboard.press('ControlOrMeta+a');
  const revised='服务改造'.repeat(12);
  await page.keyboard.insertText(revised);
  await expect(editor).toHaveText(revised);
  await aligned();
  await page.keyboard.press('Enter');
  await expect.poll(async()=>(await saved()).root.data.text).toBe(revised);
  await importFile('不可信.smm',Buffer.from(JSON.stringify({data:{text:'外来'+unsafe,richText:true,
    image:'https://example.invalid/i',attachmentUrl:'file:///Users/hidden',hyperlink:'javascript:alert(1)'}})));
  await expect.poll(async()=>(await saved()).root.data.text).toBe('外来'+unsafe);
  assert.deepEqual(Object.keys((await saved()).root.data).sort(),['expand','text','uid']);
  await click('文件');await click('恢复秘书原稿');await click('取消');
  assert.ok(await saved());
  await click('文件');await click('恢复秘书原稿');await click('恢复原稿');
  await expect.poll(()=>page.evaluate(()=>window.restored)).toBe(true);
  await page.waitForTimeout(200);
  assert.equal(await saved(),null);
  await page.setViewportSize({width:390,height:710});
  await page.evaluate(()=>{const f=document.querySelector('iframe');f.srcdoc=f.srcdoc;});
  await expect(frame.locator('.smm-node')).toHaveCount(5);
  await page.waitForTimeout(210);
  assert.ok(parseInt(await button('100%').innerText())>=85);
  assert.ok(await frame.locator('.s-tools').evaluate(t=>t.scrollWidth<=t.clientWidth));
  await click('更多工具');await click('布局与主题');
  await expect(frame.locator('.s-menu')).toContainText('配色');
  assert.ok(await layouts.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await page.setViewportSize({width:320,height:610});
  await expect.poll(()=>layouts.evaluate(el=>el.getBoundingClientRect().right<=window.innerWidth)).toBe(true);
  await expect(layouts.locator('button')).toHaveCount(12);
  await click('文件');await expect(frame.locator('.s-menu')).toContainText('导出整份草稿');
  await click('适应画布');
  assert.equal(await saved(),null);
  assert.deepEqual(requests,[]);
  assert.deepEqual(errors,[]);
  console.log('SimpleMindMap 通过离线浏览器检查。7 种格式可下载，未触发外部访问。');
} finally {
  await browser?.close();
  await rm(scratch,{recursive:true,force:true});
}
