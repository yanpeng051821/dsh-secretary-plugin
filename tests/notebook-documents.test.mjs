import assert from 'node:assert/strict';
import test from 'node:test';
import { notebookDocuments } from '../src/notebook-documents.mjs';
import { Sources } from '../src/sources.mjs';

const sources = new Sources({});
const assistant = text => ({type:'assistant/message',data:{message:{role:'assistant',content:[{type:'text',text}]}}});
const block = (name,body) => name+'\n```markdown\n'+body+'\n```';
const call = (name,args,id='w') => ({type:'tool/call',data:{name,arguments:JSON.stringify(args),callId:id}});
const receipt = (isError=false,text='written',id='w') => ({type:'tool/result',data:{message:{
  source:{kind:'tool',callId:id},toolCallId:id,isError,content:[{type:'text',text}]
}}});
function view(events) {
  const rows=events.map((e,seq)=>sources.project({kind:'dsh'},{...e,seq},seq,true,true));
  return {count:rows.length,get:i=>rows[i],priorCall(key,before){
    const calls=rows.slice(0,before).filter(x=>x.toolKey===key && x.tool.type==='tool-call');
    return calls.length===1?{match:'matched',callSeq:calls[0].tool.seq}:{match:'ambiguous'};
  }};
}

test('named Markdown replies use full evidence, keep nested fences and distinguish excerpts',()=>{
  const body='# 使用说明\n\n```js\nalert(1)\n```\n'+'正文'.repeat(1500);
  const source=view([
    assistant('````markdown filename=guide.md\n'+body+'\n````'),
    assistant(block('可以创建 `one.md` 或 `two.md`：','# 交付说明\n正文')),
    assistant(block('说明.md','# 说明')),
  ]);
  const docs=notebookDocuments(source);
  assert.deepEqual(docs.map(d=>[d.name,d.kind,d.n]),[
    ['说明.md','assistant',3],['交付说明（会话摘录）.md','excerpt',2],['guide.md','assistant',1]
  ]);
  assert.equal(docs[2].body,body);
  assert.equal(source.get(0).message.truncated,true);
});

test('plain references, snippets, malformed fences and shortened evidence are never documents',()=>{
  const rows=[
    '请查看 [说明](file:///tmp/readme.md)。',
    block('README.md 片段如下：','# Example'),
    block('搜索 README.md 生成结果：','# Search'),
    'README.md\n```markdown\n# Do not include',
    'README.md\n```shell\ncat README.md\n```',
    'README.md\n```markdown\n# Document\n```\n'+'x'.repeat(16001),
    '说明.md\n```markdown\nx\0y\n```',
    'README.md\n```markdown\n \n```',
    '完全无名的讨论\n```md\n# A heading\n```'
  ].map(assistant);
  rows.push({type:'user/message',data:{source:{kind:'user'},content:block('口述.md','普通发言')}});
  assert.deepEqual(notebookDocuments(view(rows)),[]);
});

test('only a completed matching write survives, scoped to the historical cursor',()=>{
  const source=view([
    call('Write',{file_path:'/private/project/guide.md',content:'第一版'}),receipt(),
    call('Write',{file_path:'/private/project/guide.md',content:'未成功'},'err'),receipt(true,'failed','err'),
    call('write_file',{path:'/private/project/guide.md',content:'第三版'},'next'),receipt(false,'ok','next'),
    call('write_file',{path:'/private/other/guide.md',content:'另一份'},'another'),receipt(false,'ok','another'),
  ]);
  const old=notebookDocuments(source,{cursor:4});
  assert.equal(old.length,1);
  assert.equal(old[0].body,'第一版');
  assert.equal(old[0].n,2);
  const docs=notebookDocuments(source);
  assert.deepEqual(docs.map(d=>[d.name,d.body,d.kind,d.n]),[
    ['guide.md','另一份','write',8],['guide.md','第三版','write',6]
  ]);
  assert.equal(old[0].id,docs[1].id);
  assert.notEqual(docs[0].id,docs[1].id);
  assert.doesNotMatch(JSON.stringify(docs),/private/u);
  assert.deepEqual(notebookDocuments(source,{cursor:-1}),[]);
});

test('failed, missing or ambiguous results, read tools and partial writes cannot supply Markdown',()=>{
  const write=call('write_file',{path:'a.md',content:'draft'});
  for (const rows of [
    [write], [write,write,receipt()], [write,receipt(false,'ok','other')],
    [write,receipt(false,'Exit code: 1')], [write,receipt(true)],
    [call('Read',{path:'a.md',content:'read'}),receipt(false,'# Read a.md')],
    [call('write_file',{path:'a.md',append:true,content:'partial'}),receipt()],
    [call('write_file',{path:'a.md',content:'x'.repeat(18000)}),receipt()],
    [call('apply_patch',{patch:'*** Begin Patch\n*** Update File: a.md\n+append\n*** End Patch'}),receipt()],
    [call('bash',{command:'cat >> file.md <<\'END\'\npartial\nEND'}),receipt()]
  ]) assert.deepEqual(notebookDocuments(view(rows)),[]);
});

test('complete added files and literal here-documents are inert data',()=>{
  const docs=notebookDocuments(view([
    call('apply_patch',{patchText:'*** Begin Patch\n*** Add File: docs/new.md\n+# New\n+\n+Text\n*** End Patch'}),receipt(),
    call('exec_command',{cmd:'cat > "demo file.md" <<\'END\'\n# Doc\n$(never execute)\nEND'},'c'),receipt(false,'Exit code: 0','c')
  ]));
  assert.deepEqual(docs.map(d=>[d.name,d.body]),[['demo file.md','# Doc\n$(never execute)'],['new.md','# New\n\nText']]);
});

test('inline attachments remain local and bounded, without following attachment paths',()=>{
  const data={source:{kind:'user'},content:[
    {type:'text',text:'文稿'},
    {type:'file',name:'/home/private/文档.markdown',text:'# Title\n/home/private/path\n?token=abc\napi_key=secretvalue'},
    {type:'document',filename:'other.md',content:'x'.repeat(500001)},
    {type:'file',name:'README.md',path:'README.md'},
    {type:'attachment',name:'truncated.md',truncated:true,body:'partial'},
    {type:'file',filename:'fake.md',encoding:'base64',content:'MTIz'},
    {type:'file',name:'ignored.txt',text:'ignored'},
  ]};
  const event={type:'user/message',data};
  const [doc,...rest]=notebookDocuments(view([event]));
  assert.deepEqual(rest,[]);
  assert.equal(doc.name,'文档.markdown');
  assert.equal(doc.kind,'attachment');
  assert.match(doc.body,/^# Title/u);
  assert.doesNotMatch(JSON.stringify(doc),/private|secretvalue|abc/u);
  const normal=sources.project({kind:'dsh'},event,0,true);
  assert.equal(normal.markdownAttachments,undefined);
  assert.equal(normal.message.text,'文稿');
});

test('legacy complete attachments and explicit generated outputs work without parsing JSON pasted into chat',()=>{
  const file={type:'output_file',name:'work.md',content:'# Completed'};
  const event={type:'assistant/message',data:{message:{role:'assistant',content:[file]}}};
  const legacy=sources.project({kind:'dsh'},event,0,true,false);
  assert.equal(legacy.markdownAttachments,undefined);
  const docs=notebookDocuments({count:1,get:()=>legacy});
  assert.equal(docs[0].name,'work.md');
  assert.equal(docs[0].body,'# Completed');
  assert.equal(notebookDocuments(view([event]))[0].id,docs[0].id);
  assert.deepEqual(notebookDocuments(view([assistant(JSON.stringify(event))])),[]);
  legacy.evidence.truncated=true;
  assert.deepEqual(notebookDocuments({count:1,get:()=>legacy}),[]);
});

test('total UTF-8 byte limit and file count keep complete recent entries',()=>{
  const body='一'.repeat(420000);
  const file=i=>({markdownAttachments:[{name:i+'.md',body}]});
  const docs=notebookDocuments({count:4,get:file});
  assert.deepEqual(docs.map(d=>d.n),[4,3]);
  assert.ok(docs.every(d=>d.body===body));
  const tiny=notebookDocuments({count:130,get:i=>({markdownAttachments:[{name:i+'.md',body:'hello'}]})});
  assert.equal(tiny.length,120);
  assert.equal(tiny[0].n,130);
});
