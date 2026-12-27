// Run after npm run build with React and react-dom available from the DSH host.
import { chromium,expect } from '@playwright/test';
import { build } from 'esbuild';
import { dirname,resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const root=resolve(import.meta.dirname,'..');
const ui=await build({
  stdin:{contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    window.__ModuleLoader__={load({factory}){
      const plugin=factory(id=>{if(id==='react')return React; throw Error(id)});
      const listeners=new Set();
      let active='zh',App;
      window.switchLocale=lang=>{active=lang;for(const update of listeners)update()};
      plugin.apply({
        effect(fn){fn()},inject(){},
        locale:{getSnapshot:()=>({active}),register(){},subscribe(fn){listeners.add(fn);return ()=>listeners.delete(fn)}},
        slots:{inject(name,fn){fn()},register({name},Component){if(name==='main')App=Component}}
      });
      createRoot(document.getElementById('root')).render(React.createElement(App));
    }};
  `,resolveDir:root},
  nodePaths:process.env.REACT_DOM_MODULE?[dirname(dirname(process.env.REACT_DOM_MODULE))]:[],
  write:false,bundle:true,platform:'browser',define:{'process.env.NODE_ENV':'"production"'}
});
const bundle=await readFile(resolve(root,'dist/client.js'),'utf8');
const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL||'chrome'});
try{
  const page=await browser.newPage({viewport:{width:1150,height:770}});
  const errors=[];
  page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
  page.setDefaultTimeout(4000);
  const source={id:'one',kind:'dsh',title:'原始会话',workspace:{id:'example',title:'default-workspace'}};
  const note={title:'原始笔记',batch:1,lead:'Overview',support:[],history:[],
    items:{1:{id:1,at:1,day:'2026-02-18',title:'Test',body:'Body',facts:[],refs:[1]}},
    main:[{title:'Example',parts:[{title:'Chapter',ids:[1]}]}],
    synthesis:{groups:[{title:'Group',topics:[{title:'目录',questions:[{title:'保存',answer:'原始内容',ids:[1],refs:[1]}]}]}]}};
  const api={
    secretaries:[{id:'one',name:'搜索',sources:[source],notebook:{title:note.title,topics:1,questions:2},updatedAt:Date.now()}],
    sources:[source,{...source,id:'two',title:'会话二',workspace:{id:'other',title:'Other'}}],
    'notebook-status':{rev:1},
    notebook:{series:'example',editions:[{series:'example'}],book:{name:'Demo',batches:[note]}},
    'notebook-documents':{files:[]},
    'notebook-estimate':{low:.5,high:1,quote:'test',segments:3}
  };
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.href==='https://host.invalid/')return route.fulfill({contentType:'text/html',
      body:'<!DOCTYPE html><style>body{margin:0}#root{height:100dvh}</style><div id="root"></div>'});
    const path=url.pathname.split('/').pop();
    if(!Object.hasOwn(api,path)||url.origin!=='https://host.invalid'){errors.push(path);return route.abort()}
    return route.fulfill({json:api[path]});
  });
  await page.goto('https://host.invalid/');
  await page.addScriptTag({content:ui.outputFiles[0].text});
  await page.addScriptTag({content:bundle});
  const button=name=>page.getByRole('button',{name,exact:true});
  const switchTo=lang=>page.evaluate(lang=>window.switchLocale(lang),lang);
  const checkWidth=async()=>{
    for(const width of [320,390,720,940,1150]){
      await page.setViewportSize({width,height:770});
      const overflow=await page.evaluate(()=>[...document.querySelectorAll('main,.cs-hub-scroll,.cs-hub-toolbar,.cs-modal,.cs-modal-footer,.cs-link-toolbar,.nb-tools,.nb-views,.nb-volume')].filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>[e.className,e.scrollWidth,e.clientWidth]));
      assert.deepEqual(overflow,[],String(width)+'px '+JSON.stringify(overflow));
    }
  };
  await expect(button('创建秘书')).toBeVisible();
  await switchTo('en-US');
  await expect(page.locator('.nb-volume-stats')).toHaveText('1 topic · 2 Q&As');
  await expect(button('Open 搜索')).toBeVisible();
  await checkWidth();
  await button('New secretary').click();
  await expect(page.getByRole('combobox')).toHaveText('All workspaces');
  await page.getByRole('dialog').getByRole('searchbox').fill('会话二');
  await page.getByRole('radio').first().check();
  const input=page.getByRole('textbox',{name:'Secretary name'});
  await input.fill('草稿 draft');
  await checkWidth();
  await switchTo('zh-CN');
  await expect(page.getByRole('textbox',{name:'秘书名称'})).toHaveValue('草稿 draft');
  await button('关闭').click();
  await button('进入 搜索').click();
  const frame=page.frameLocator('iframe');
  await expect(frame.locator('body')).toContainText('原始内容');
  const firstFrame=page.frames()[1];
  await switchTo('en');
  await expect(frame.locator('html')).toHaveAttribute('lang','en');
  await expect(frame.locator('body')).toContainText('原始内容');
  await expect(button('Documents')).toBeVisible();
  await expect(button('Edit')).toBeEnabled();
  await checkWidth();
  await button('Edit').click();
  await expect(button('Save')).toBeVisible();
  await switchTo('zh');
  await expect(button('保存')).toBeVisible();
  assert.equal(page.frames()[1],firstFrame);
  await button('取消').click();
  await switchTo('en');
  await page.locator('.nb-more summary').click();
  await button('Update notes').click();
  await expect(page.getByRole('dialog')).toContainText('Spending limit');
  await expect(button('Confirm')).toBeEnabled();
  await checkWidth();
  await switchTo('zh');
  await expect(button('确认整理')).toBeVisible();
  assert.deepEqual(errors,[]);
  console.log('Host language, creation form, reader, estimate and mobile layouts passed.');
}finally{await browser.close()}
