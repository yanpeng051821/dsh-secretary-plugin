// Notes, maps, search and chronology all address the same published questions.
// Section IDs are only used to look up a citation or follow an older link.
const synthesis=(()=>{
 let topic,question,branch
 function reset(){topic=0;question=-1;branch=-1}
 const groups=()=>D.synthesis?.groups||[]
 const available=()=>!!groups().length
 const topics=()=>groups().flatMap((g,i)=>g.topics.map((t,j)=>({...t,group:i,position:j})))
 function showNotes(to){
  nav(0,to)
  if(to==='note'&&question>=0)$('#'+key(question))?.focus({preventScroll:true})
 }
 function locateQuestion(id,to){
  const list=topics()
  for(const field of ['ids','refs']){
   for(const [i,t] of list.entries()){
    const n=t.questions.findIndex(q=>q[field].includes(id))
    if(n>=0){
     topic=i;question=n;branch=to==='map'?i:-1
     return
    }
   }
  }
 }
 const text=s=>esc(labelOnly(s))
 const control=(cmd,html,n='')=>'<button data-syn="'+cmd+'" data-n="'+esc(n)+'">'+html+'</button>'
 const key=n=>'syn-question-'+n
 function directory(list){
  return list.map((t,n)=>(list[n-1]?.group===t.group?'':'<div class="syn-label" style="'+color(t.group)+'">'+text(groups()[t.group].title)+'</div>')+
    '<button data-syn="topic" data-n="'+n+'" style="'+color(t.group)+'"'+(n===topic?' aria-current="page"':'')+'><small>'+num(n+1)+'</small>'+text(t.title)+'</button>').join('')
 }
 function answerText(answer,open){
  if(open)return paragraphs(answer)
  const intro=answer.trim().split(/\n/,1)[0].trim()
  // Avoid cutting through emphasis, links or inline code at the first period.
  if(/[`*_~\[]|^(?:#|>|\|)/.test(intro)){
    const line=document.createElement('div')
    line.innerHTML=paragraphs(intro)
    const plain=line.textContent.trim()
    if(plain.length>128)return '<p>'+esc(Array.from(plain).slice(0,100).join(''))+'…</p>'
    return plain?line.innerHTML:'<p>…</p>'
  }
  const first=intro.match(/^.{1,128}?[。！？](?:[”’」])?/u)
  return paragraphs(first?.[0]||(intro.length<=128?intro:Array.from(intro).slice(0,100).join('')+'…'))
 }
 // Match the final outline used for exports and new canvases. Older chapters
 // without a review retain their original lead. An author's own lead is kept.
 function shortView(doc=D){
  const lead=doc.lead?.trim()||'',answer=doc.finalReview?.answer?.trim()||''
  const authored=doc.editedFields?.includes('lead')
  if(!answer)return {lead,answer:''}
  const normalize=value=>labelOnly(value).replace(/\s+/gu,'')
  const sameLead=normalize(lead)===normalize(answer)
  const duplicate=Object.values(doc.items).some(x=>normalize(x.body)===normalize(answer))
  return {lead:authored?lead:'',answer:duplicate||authored&&sameLead?'':answer}
 }
 function conclusion(){
  const {lead,answer}=shortView()
  const intro=lead&&(D.finalReview||order.length>1||D.editedFields?.includes('lead'))?
   '<div class="lead">'+paragraphs(lead)+'</div>':''
  if(!answer)return intro
  const refs=[...new Set(D.finalReview.refs)].filter(id=>Number.isSafeInteger(id)&&items[id])
  const links=refs.map(id=>go(id,'note',icon('book',13)+'<span>'+text(items[id].title)+'</span>')).join('')
  return intro+'<div class="lead syn-conclusion">'+paragraphs(answer)+
   (links?'<div class="syn-links" role="group" '+uiAttr('aria-label','结论依据')+'>'+links+'</div>':'')+'</div>'
 }
 function mapSummary(){
  if(!D.finalReview||editing)return ''
  const {lead,answer}=shortView()
  return [lead,answer].filter(Boolean).join('\n\n')
 }
 function sourceButtons(q,n,ti){
  const button=(cmd,html)=>'<button data-syn="'+cmd+'" data-topic="'+ti+'" data-n="'+n+'">'+html+'</button>'
  const refs=q.refs.length?button('refs',icon('book',14)+ui('依据 '+q.refs.length+' 节')):''
  const related=q.ids.some(id=>!q.refs.includes(id))?button('related',icon('back',14)+ui('关联 '+q.ids.length+' 节')):''
  return refs+related
 }
 function readTopic(list){
  const t=list[topic]
  const rows=t.questions.map((q,n)=>{
   const long=Array.from(q.answer).length>150,open=!long||question===n
   const bodyId=key(n)+'-answer'
   const toggle=long?'<button data-syn="answer" data-n="'+n+'" aria-expanded="'+open+'" aria-controls="'+bodyId+'">'+
    ui(open?'收起回答':'展开回答')+'</button>':''
   return '<section id="'+key(n)+'" tabindex="-1"><h2><small>'+num(n+1)+'</small>'+text(q.title)+'</h2>'+
     '<div id="'+bodyId+'">'+answerText(q.answer,open)+'</div><div class="syn-links">'+toggle+sourceButtons(q,n,topic)+'</div>'+attachments([...q.ids,...q.refs])+'</section>'
  }).join('')
  space.innerHTML='<div class="syn-note"><nav '+uiAttr('aria-label','专题目录')+' class="syn-index">'+directory(list)+'</nav>'+
   '<article style="'+color(t.group)+'"><div class="syn-heading">'+
   '<span>'+text(groups()[t.group].title)+'</span>'+control('branch',icon('map',14)+ui('专题导图'),topic)+
   '</div><h1 tabindex="-1">'+text(t.title)+'</h1>'+rows+'</article></div>'
  space.scrollTop=0
  space.querySelector('[aria-current]')?.scrollIntoView({block:'nearest'})
  if(question>=0)$('#'+key(question))?.scrollIntoView({block:'start'})
 }
 // Use measured positions so the connectors follow multi-line titles and
 // the compact single-column layout without scaling the text down.
 const observer=new ResizeObserver(()=>{
  const map=space.querySelector('.syn-tree')
  if(!map)return
  const origin=map.getBoundingClientRect(),root=map.querySelector('h1')
  let paths=''
  for(const child of map.querySelectorAll('[data-parent]')){
   const parentNode=child.dataset.parent?map.querySelector('#'+child.dataset.parent):root
   const a=parentNode.getBoundingClientRect(),b=child.getBoundingClientRect()
   const right=b.left>=a.right
   const x=(right?a.right:a.left)-origin.left,y=a.top+a.height/2-origin.top
   const u=(right?b.left:b.right)-origin.left,v=b.top+b.height/2-origin.top
   const mid=(x+u)/2
   paths+='<path stroke="'+getComputedStyle(child).color+'" d="M'+x+' '+y+' C'+mid+' '+y+' '+mid+' '+v+' '+u+' '+v+'"/>'
  }
  map.querySelector('.syn-edges').innerHTML=paths
 })
 function atlas(list){
  const focused=list[branch]
  const heading=focused||D
  const rows=focused?
   focused.questions.map((q,n)=>({group:focused.group,leaves:[{title:q.title,index:n}]})):
   groups().map((g,i)=>({group:i,title:g.title,leaves:list.flatMap((t,index)=>t.group===i?[{...t,index}]:[])}))
  const split=rows.length===1?0:Math.ceil(rows.length/2)
  function side(start,end){
   return rows.slice(start,end).map((row,j)=>{
    const id=focused?'':'syn-group-'+(start+j)
    return '<div class="syn-branch" style="'+color(row.group)+'">'+
     (focused?'':'<h2 data-parent="" id="'+id+'">'+text(row.title)+'</h2>')+
     '<div class="syn-leaves">'+row.leaves.map(t=>
      '<button data-parent="'+id+'" data-syn="'+(focused?'question':'branch')+'" data-n="'+t.index+'">'+
      '<span>'+text(t.title)+'</span>'+(focused?'':'<small>'+ui(t.questions.length+' 条问答')+'</small>')+'</button>'
     ).join('')+'</div></div>'
   }).join('')
  }
  space.innerHTML='<div class="syn-tree'+(focused?' syn-focus':'')+(split?'':' syn-one')+'">'+
   '<svg class="syn-edges" aria-hidden="true"></svg>'+
   '<h1 tabindex="-1">'+text(heading.title)+'</h1><div class="syn-side syn-left">'+side(0,split)+
   '</div><div class="syn-side">'+side(split)+'</div></div>'
  space.scrollTop=0
  const map=space.querySelector('.syn-tree')
  observer.observe(map)
  for(const node of map.querySelectorAll('h1,[data-parent]'))observer.observe(node)
 }
 // Every question appears once. A range records the span of its dated sources.
 function timeline(list){
  const events=list.flatMap((t,ti)=>t.questions.map((q,n)=>{
   let start='',end='',at=Infinity
   for(const id of new Set([...q.ids,...q.refs])){
    const x=items[id],d=x?.day
    if(typeof d!=='string'||!/^[1-9]\d{3}-\d\d-\d\d$/.test(d)||!Number.isFinite(Date.parse(d))||new Date(d).toISOString().slice(0,10)!==d)continue
    if(!start||d<start){start=d;at=Infinity}
    if(d===start&&Number.isFinite(x.at))at=Math.min(at,x.at)
    if(d>end)end=d
   }
   return {t,ti,q,n,start,end,at}
  }))
  events.sort((a,b)=>Number(!a.start)-Number(!b.start)||a.start.localeCompare(b.start)||a.at-b.at||a.ti-b.ti||a.n-b.n)
  const days=new Map()
  for(const event of events){
   const date=event.start||'未知日期'
   if(!days.has(date))days.set(date,[])
   days.get(date).push(event)
  }
  function entry({t,ti,q,n,start,end}){
   const span=end!==start?'<time datetime="'+end+'">'+ui('至')+' '+end+'</time>':''
   const answer=Array.from(q.answer).length>150?
    '<div class="syn-preview">'+answerText(q.answer,false)+'</div>'+
    '<details><summary><span>'+ui('展开回答')+'</span><span>'+ui('收起回答')+'</span></summary>'+paragraphs(q.answer)+'</details>':paragraphs(q.answer)
   return '<section class="syn-event" id="syn-event-'+ti+'-'+n+'" style="'+color(t.group)+'">'+
    '<div class="syn-event-meta"><span>'+text(t.title)+'</span>'+span+'</div>'+
    '<h3><button data-syn="hit" data-n="'+ti+'" data-question="'+n+'" '+uiAttr('title','在笔记中阅读')+'>'+
    text(q.title)+icon('right',14)+'</button></h3>'+answer+
    '<div class="syn-links">'+sourceButtons(q,n,ti)+'</div>'+attachments([...q.ids,...q.refs])+'</section>'
  }
  const groups=[...days]
  const nav=days.size>1?'<nav class="syn-index syn-days" '+uiAttr('aria-label','讨论日期')+'>'+
   groups.map(([date,rows],i)=>'<button data-syn="day" data-n="'+i+'">'+dateText(date)+'<small>'+ui(rows.length+' 条问答')+'</small></button>').join('')+'</nav>':''
  tools.innerHTML=nav?control('directory',icon('back',15)+ui('讨论日期')):''
  space.innerHTML='<div class="syn-timeline">'+nav+'<article '+uiAttr('aria-label','按首次讨论日期排列')+'>'+
   groups.map(([date,rows],i)=>'<h2 id="syn-day-'+i+'" tabindex="-1">'+dateText(date)+'</h2>'+rows.map(entry).join('')).join('')+
   '</article></div>'
  space.scrollTop=0
 }

 // Editing from the timeline opens the first question still visible. Its
 // position is restored after saving or cancelling, even across a long day.
 function currentEvent(){
  const top=space.getBoundingClientRect().top
  const row=Array.from(space.querySelectorAll('.syn-event')).find(el=>el.getBoundingClientRect().bottom>top+12)
  if(!row)return
  const {n,question:q}=row.querySelector('[data-syn=hit]').dataset
  topic=+n;question=+q
  return {id:row.id,y:row.getBoundingClientRect().top-top,expanded:!!row.querySelector('details[open]')}
 }
 function editor(list){
  const t=list[topic],g=t.group,pair=g+'-'+t.position
  tools.innerHTML=control('directory',icon('back',15)+ui('专题目录'))
  space.innerHTML='<div class="syn-note syn-editor writing-page"><nav '+uiAttr('aria-label','专题目录')+' class="syn-index">'+directory(list)+'</nav>'+
   '<article style="'+color(g)+'">'+
   headingField('root','笔记标题',1)+headingField('g'+g,'方向标题',2)+headingField('t'+pair,'专题标题',3)+
   t.questions.map((q,n)=>{
    const k='q'+pair+'-'+n
    return '<section id="'+key(n)+'" class="writing-item">'+
      headingField(k,'问题 '+(n+1),4)+field(k,'answer','回答 '+(n+1),'body-field')+'</section>'
   }).join('')+'</article></div>'
  writer.sync()
  space.scrollTop=0
  space.querySelector('[aria-current]')?.scrollIntoView({block:'nearest'})
  if(question>=0)$('#'+key(question))?.scrollIntoView({block:'start'})
 }
 function reveal(address){
  if(address==='root')return
  const [i,j,n]=address.slice(1).split('-').map(Number)
  const list=topics()
  topic=list.findIndex(t=>t.group===i&&(j===undefined||j===t.position))
  question=n??-1
  editor(list)
 }
 function updateLabel(address,value){
  const index=space.querySelector('.syn-editor .syn-index')
  if(!index||address==='root'||address.startsWith('q'))return
  if(address.startsWith('g'))index.querySelectorAll('.syn-label')[+address.slice(1)].textContent=value
  else{
   const button=index.querySelector('[aria-current]')
   button.replaceChildren(button.querySelector('small'),value)
  }
 }
 function render(){
  observer.disconnect()
  document.body.classList.toggle('has-topics',available())
  if(!available())return false
  document.body.classList.remove('single-note')
  space.classList.add('syn-view')
  const list=topics()
  ctx.innerHTML=ui(list.length+' 个专题')+' · '+ui(list.reduce((n,t)=>n+t.questions.length,0)+' 条问答')
  scale.hidden=true
  if(editing)editor(list)
  else if(view==='time')timeline(list)
  else if(view==='map'){
   tools.innerHTML=(branch>=0?control('all',icon('left',14)+ui('全篇导图'))+control('topic',ui('读专题'),branch):'')+
    action('canvas','自由画布','自由画布')
   atlas(list)
  }else{
   tools.innerHTML=control('directory',icon('back',15)+ui('专题目录'))
   readTopic(list)
  }
  return true
 }
 function sourceList(kind,ti,n,page,prior){
  const q=topics()[ti].questions[n],references=kind==='refs'
  const ids=references?q.refs:q.ids
  const count=Math.ceil(ids.length/8)
  const rows=ids.slice(page*8,page*8+8).map(id=>{
   const x=items[id]
   const body=labelOnly(x.body),snippet=Array.from(body).slice(0,85).join('')
   return control('source','<small>'+dateText(x.day)+'</small><strong>'+text(x.title)+'</strong>'+
    (references?'<span>'+esc(snippet)+(snippet.length<body.length?'…':'')+'</span>':''),id)
  }).join('')
  const pager=count>1?'<nav class="syn-pager" '+uiAttr('aria-label','小节分页')+'>'+
   '<button data-syn="prev"'+(!page?' disabled':'')+' data-ui="上一页">'+uiText('上一页')+'</button><span aria-live="polite">'+
   (page+1)+' / '+count+'</span><button data-syn="next"'+(page+1>=count?' disabled':'')+' data-ui="下一页">'+uiText('下一页')+'</button></nav>':''
  showList((references?'引用依据':'关联小节')+' · '+ids.length,
   '<div class="syn-sources" data-kind="'+kind+'" data-page="'+page+'" data-topic="'+ti+'" data-question="'+n+'">'+rows+'</div>'+pager)
  if(prior)$('#listBody [data-syn=source][data-n="'+prior+'"]')?.focus()
 }
 function sourceDetail(id,source,ref){
  const x=items[id]
  const back=source?'<button data-syn="sources" data-n="'+id+'">'+icon('left',14)+ui('返回列表')+'</button>':''
  const attrs=source?' data-kind="'+source.kind+'" data-page="'+source.page+'" data-topic="'+source.topic+'" data-question="'+source.question+'"':''
  const refs=ref?[...new Set([ref,...x.refs])]:x.refs
  showList('引用详情','<div class="syn-evidence"'+attrs+'><div class="between">'+back+'<time>'+dateText(x.day)+'</time></div>'+
   '<h3 tabindex="-1">'+text(x.title)+'</h3>'+paragraphs(x.body)+attachments(x.id)+
   (refs.length?'<div class="refs">'+ui('原会话位置')+' '+refText(refs)+'</div>':'')+facts(x)+'</div>')
  $('#listBody h3').focus({preventScroll:true})
 }
 function matches(query,match,excerpt,byRef){
  if(!available()){
   const conclusion=shortView().answer
   return query&&conclusion&&match(conclusion)?
    control('conclusion','<small>'+ui('整理结论')+'</small><span class="hit">'+excerpt(conclusion)+'</span>'):''
  }
  const reference=byRef?Number(query.slice(1)):0
  const evidence=[],hits=[]
  for(const [i,t] of topics().entries()){
   const group=groups()[t.group].title
   const path='<small>'+text(group)+'　›　'+text(t.title)+'</small>'
   if(!query||match(group,t.title,D.title))hits.push(control('topic','<small>'+text(group)+'</small>'+text(t.title),i))
   if(!query)continue
   for(const [j,q] of t.questions.entries()){
    const result='<button data-syn="hit" data-n="'+i+'" data-question="'+j+'" style="'+color(t.group)+'">'+path+text(q.title)
    if(match(q.title,q.answer)){
     hits.push(result+'<span class="hit">'+excerpt(q.answer)+'</span></button>')
     continue
    }
    // Keep the result at question level even for a phrase found only in the supporting material.
    const id=[...new Set([...q.refs,...q.ids])].find(id=>{
     const x=items[id]
     return byRef?x.refs.includes(reference)||x.facts?.some(f=>f.refs.includes(reference)):
      match(x.title,x.body,x.day,day(id))||x.facts?.some(f=>match(f.body,f.day))
    })
    if(!id)continue
    const detail=byRef?ui('原会话位置')+' · '+esc(query):ui('关联小节')+' · '+text(items[id].title)
    evidence.push('<button data-syn="proof" data-n="'+id+'" data-ref="'+reference+'">'+path+text(q.title)+
     '<span class="hit">'+detail+'</span></button>')
   }
  }
  return hits.concat(evidence).join('')
 }
 function click(button){
  const {syn:cmd,n}=button.dataset
  if(button.closest('#search')){
   $('#search').close()
   if(cmd==='conclusion'){
    nav(0,'note')
    space.querySelector('.syn-conclusion')?.scrollIntoView({block:'start'})
    return
   }
   if(cmd==='proof'){sourceDetail(+n,null,+button.dataset.ref);return}
  }
  if(cmd==='hit'){
   topic=+n;question=+button.dataset.question;branch=-1
   showNotes('note')
   return
  }
  if(cmd==='answer'){
   const open=button.getAttribute('aria-expanded')!=='true'
   question=open?+n:-1
   const el=document.getElementById(button.getAttribute('aria-controls'))
   el.innerHTML=answerText(topics()[topic].questions[+n].answer,open)
   button.setAttribute('aria-expanded',String(open))
   button.innerHTML=ui(open?'收起回答':'展开回答')
   if(!open)button.scrollIntoView({block:'nearest'})
   return
  }
  if(cmd==='directory'){
   if(view==='time'&&!editing)showList('讨论日期',space.querySelector('.syn-days').outerHTML)
   else showList('专题目录','<div class="syn-index">'+directory(topics())+'</div>')
   return
  }
  if(cmd==='day'){
   closeList()
   const target=$('#syn-day-'+n)
   target.scrollIntoView({block:'start'})
   target.focus({preventScroll:true})
   return
  }
  if(cmd==='refs'||cmd==='related'){
   sourceList(cmd,+button.dataset.topic,+n,0)
   return
  }
  if(cmd==='source'){
   sourceDetail(+n,button.closest('.syn-sources').dataset)
   return
  }
  if(cmd==='sources'||cmd==='prev'||cmd==='next'){
   const data=$('#listBody [data-kind]').dataset
   const next=+data.page+(cmd==='prev'?-1:cmd==='next'?1:0)
   sourceList(data.kind,+data.topic,+data.question,next,+n)
   if(cmd!=='sources'){
    const target=$('.syn-pager [data-syn="'+cmd+'"]:enabled')||$('.syn-pager button:enabled')
    target.focus({preventScroll:true})
   }
   return
  }
  closeList()
  if(editing&&cmd==='topic'){
   topic=+n;question=-1
   if(branch>=0)branch=topic
   editor(topics())
   if(!writer.previewing())space.querySelector('[data-address^=t]').focus({preventScroll:true})
   return
  }
  if(cmd==='topic'||cmd==='branch'){
   topic=+n;question=-1
   if(cmd==='topic'&&branch!==topic)branch=-1
  }
  if(cmd==='branch'||cmd==='all'){
   branch=cmd==='all'?-1:topic
   nav(0,'map')
  }else{
   if(cmd==='question'){topic=branch;question=+n}
   nav(0,'note')
  }
  const dest=cmd==='question'?$('#'+key(question)):space.querySelector('h1')
  dest?.focus({preventScroll:true})
 }
 return {render,reset,available,locateQuestion,reveal,updateLabel,currentEvent,showNotes,click,shortView,conclusion,mapSummary,matches}
})()
