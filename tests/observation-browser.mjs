// Starts an isolated, loopback-only DSH; exercises the real plugin with the synthetic provider.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {chromium,expect} from '@playwright/test';
import {seedSession,installGraph} from './browser-source-fixture.mjs';

const home=await mkdtemp(join(tmpdir(),'dsh-observer-')),probe=createServer().listen(0,'127.0.0.1');
await once(probe,'listening');const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
const host=spawn(process.execPath,['scripts/dev.mjs'],{env:{...process.env,SECRETARY_DEV_HOME:home,SECRETARY_PORT:String(port),SECRETARY_TEST_MODE:'1'},stdio:['ignore','pipe','pipe']});
let browser;
try{
  const url=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('No development host readiness signal')),30000);
    let tail='';const examine=chunk=>{tail=(tail+chunk).slice(-8000);const address=tail.match(/dsh web: (http:\/\/[^\s]+)\s/);
      if(address){clearTimeout(timer);resolve(address[1]);}};
    host.stdout.on('data',examine);host.stderr.on('data',examine);
    host.once('exit',()=>{clearTimeout(timer);reject(Error('Isolated DSH stopped before readiness'));});
  });
  assert.equal(new URL(url).hostname,'127.0.0.1');process.env.SECRETARY_TEST_URL=url;
  browser=await chromium.launch({channel:'chrome'});const page=await browser.newPage({viewport:{width:1280,height:900}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));await page.goto(url);
  const proceed=page.getByRole('button',{name:'继续',exact:true});
  await Promise.race([proceed.waitFor({timeout:8000}),page.waitForTimeout(2800)]).catch(()=>{});
  if(await proceed.isVisible()){await proceed.click();await proceed.waitFor({state:'hidden'});}
  await page.waitForTimeout(500);
  await page.keyboard.press('Escape');await page.getByRole('button',{name:'秘书',exact:true}).click();
  const source=await seedSession(page);
  const created=await page.request.post(new URL('/api/cognitive-secretary/create',url).href,{data:{name:'建模现场验收',sources:[source],
    settings:{provider:'secretary-test',model:'synthetic-kit',consent:true}}});
  assert.equal(created.status(),200);const {id}=await created.json();await installGraph(page,id);
  await page.getByRole('button',{name:'进入 建模现场验收',exact:true}).click({timeout:12000});
  await page.getByRole('button',{name:'会话处理',exact:true}).click();
  const route=path=>new URL(`/api/cognitive-secretary/${path}${path.includes('?')?'&':'?'}secretaryId=${id}`,url).href;
  const get=async path=>(await page.request.get(route(path))).json();
  const before=await get('state');assert.equal((await get(`state?knownRevision=${before.state.revision}`)).state,null);
  await page.getByRole('button',{name:'处理下一批',exact:true}).click();
  const panel=page.getByRole('region',{name:'秘书建模现场'});
  await expect(panel).toContainText('已写入版本',{timeout:35000});
  await expect(panel).toContainText('该版本写入的结构');
  await expect(panel).toContainText('合成任务');
  const run=(await get('state')).coverage[source.id].batchRun;
  assert.equal(run.trace.filter(e=>e.stage==='dispatch'&&e.outcome==='passed').length,1);
  assert.ok(run.trace.some(e=>e.stage==='evidence-read'&&e.outcome==='passed'));
  assert.ok(run.trace.some(e=>e.stage==='stage'&&e.outcome==='passed'));
  assert.ok(!run.draftShape.rows.some(r=>'title'in r||'fields'in r));
  await mkdir('.runtime/screenshots',{recursive:true});
  for(const width of [1280,390]){
    if(width===390){
      const close=page.getByRole('button',{name:'收起侧边栏',exact:true}).first();
      if(await close.isVisible())await close.click();
    }
    await page.setViewportSize({width,height:900});
    if(width===390){
      await panel.scrollIntoViewIfNeeded();
      await expect.poll(()=>panel.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.left+24,Math.max(0,r.top)+32));})).toBe(true);
    }
    assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await panel.screenshot({path:`.runtime/screenshots/observer-${width}.png`});
  }
  await panel.getByRole('button',{name:'查看认知导图'}).click();await expect(page.locator('.cs-node').first()).toBeVisible();
  assert.deepEqual(errors,[]);console.log('PASS isolated DSH: map → workbench → native dispatch/read/stage → revision and topology replay → map; desktop and mobile');
}finally{await browser?.close();if(host.exitCode===null&&host.signalCode===null){const stopped=once(host,'exit');host.kill('SIGTERM');await stopped;}}
