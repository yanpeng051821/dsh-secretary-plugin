// Runs inside the sandboxed reader. Only explicit text fields cross the save boundary.
// The original batch remains in session until the host acknowledges the write.
let editing=false, waiting=false, dirty=false, mapKey='', original=null
const notify=(type,extra={})=>parent.postMessage({type,batch,view,...extra},'*')
function atKey(doc,key){
 if(key==='conclusion')return {row:doc.finalReview,address:{kind:'conclusion'}}
 if(key==='root')return {row:doc,address:{kind:'document'}}
 const [i,j,question]=key.slice(1).split('-').map(Number)
 if(key[0]==='g')return {row:doc.synthesis.groups[i],address:{kind:'group',index:i}}
 if(key[0]==='t')return {row:doc.synthesis.groups[i].topics[j],address:{kind:'topic',index:i,topic:j}}
 if(key[0]==='q'){
   return {row:doc.synthesis.groups[i].topics[j].questions[question],address:{kind:'question',index:i,topic:j,question}}
 }
 if(key[0]==='l')return {row:doc.items[i],address:{kind:'item',id:i}}
 if(key[0]==='r')return {row:doc.main[i],address:{kind:'main',index:i}}
 return {row:doc.main[i].parts[j],address:{kind:'part',index:i,part:j}}
}
let timelineAnchor=null
const modified=new Map()
function field(key,prop,label,style){
 const row=atKey(D,key).row,value=row[prop]??''
 const attr=' class="writing '+style+'" '+uiAttr('aria-label',label)+' data-address="'+key+'" data-prop="'+prop+'"'
 if(prop==='day')return '<input type="date" '+attr+' value="'+esc(value)+'">'
 const max=prop==='title'?200:prop==='lead'?50000:100000
 return '<textarea rows="1" spellcheck="false" maxlength="'+max+'" '+attr+
   ' '+uiAttr('placeholder',label)+'>'+esc(value)+'</textarea>'
}
function headingField(key,label,level){
 const title=field(key,'title',label,'heading-field')
 return level?'<div class="md-heading" data-level="'+level+'"><span aria-hidden="true">'+'#'.repeat(level)+'</span>'+title+'</div>':title
}
function itemFields(x){
 const key=l(x.id)
 return '<div class="written-date">'+field(key,'day','日期','date-field')+'</div>'+
   headingField(key,'小节标题')+field(key,'body','小节正文','body-field')
}
function introductionFields(){
 const lead=()=>field('root','lead','导读（可选）','body-field lead-field')
 if(!D.finalReview)return lead()
 const visible=synthesis.shortView(original)
 return (visible.lead||original.editedFields?.includes('lead')?lead():'')+
   (visible.answer?'<label>'+ui('整理结论')+field('conclusion','answer','整理结论','body-field lead-field')+'</label>':'')
}
function editableArticle(){
 const time=view==='time',single=!time&&order.length===1
 const entry=n=>'<section id="'+l(n)+'" class="writing-item">'+itemFields(items[n])+'</section>'
 let content='',links=''
 if(time){
   content='<h1>'+ui('时间线')+'</h1>'+(D.finalReview?introductionFields():'')
   for(const n of order){
     links+='<button class="subtoc" data-jump="'+l(n)+'">'+dateText(day(n))+'　'+esc(labelOnly(items[n].title))+'</button>'
     content+=entry(n)
   }
 }else{
   const lead=introductionFields()
   content='<h1>'+headingField('root','笔记标题')+'</h1>'
   if(single){
     const n=order[0],key=l(n)
     const showMore=D.editedFields?.includes('lead')||items[n].editedFields?.includes('title')||
       modified.get(key)?.title!==undefined||modified.get('root')?.lead!==undefined
     if(D.finalReview)content+=lead
     content+='<section id="'+key+'" class="writing-item"><div class="written-date">'+field(key,'day','日期','date-field')+'</div>'+
       field(key,'body','小节正文','body-field')+'</section>'+
       '<details class="extra-title"'+(showMore?' open':'')+'><summary>'+ui('小节标题与导读')+'</summary>'+
       headingField(key,'小节标题')+(D.finalReview?'':lead)+'</details>'
   }else{
    content+=lead
    works().forEach((w,i)=>{
     links+='<button class="subtoc strong" data-jump="'+r(i)+'">'+num(i+1)+'　'+esc(w.title)+'</button>'
     content+='<h2 id="'+r(i)+'">'+headingField(r(i),'主线标题')+'</h2>'
     w.parts.forEach((g,j)=>{
       const chapter=g.title&&g.title!==w.title&&g.ids.length>1
       const key=chapter?p(i,j):l(g.ids[0])
       if(chapter)content+='<h3 id="'+key+'">'+headingField(key,'章节标题')+'</h3>'
       links+='<button class="subtoc" data-jump="'+key+'">'+esc(chapter?g.title:items[g.ids[0]].title)+'</button>'
       content+=g.ids.map(entry).join('')
     })
    })
   }
 }
 space.innerHTML='<div class="reading writing-page'+(single?' single':'')+'"><nav id="toc"><div class="muted">'+
   ui(time?'时间线':'目录')+'</div><div id="chapters">'+links+'</div></nav><article>'+content+'</article></div>'
 writer.sync()
 if(focus)$('#'+l(focus))?.scrollIntoView({block:'start'})
 else space.scrollTop=0
}
function mapEditor(){
 const key=mapKey
 detail.hidden=!key
 if(!key){detail.replaceChildren();delete detail.dataset.item;return}
 if(detail.dataset.item==='write-'+key)return
 detail.dataset.item='write-'+key
 const {address,row}=atKey(D,key)
 const label={document:'笔记',main:'主线',part:'章节',item:'小节'}[address.kind]
 const fields=address.kind==='item'?itemFields(row):headingField(key,label+'标题')+
   (key==='root'?introductionFields():'')
 detail.className=''
 detail.innerHTML='<div class="readingHead"><strong>'+ui('编辑'+label)+'</strong>'+action('close',icon('x',18),'关闭详情')+'</div>'+
   '<div class="leaf writing-item">'+fields+'</div>'
 writer.sync()
 detail.scrollTop=0
}
function selectForEdit(key){
 if(waiting)return
 mapKey=key
 focus=selected=key.startsWith('l')?+key.slice(1):0
 if(focus)spread(focus)
 refresh(key)
 detail.querySelector('.heading-field')?.focus({preventScroll:true})
}
function refreshOrder(){
 items=D.items
 order=Object.values(items).sort((a,b)=>(a.day??'未知日期').localeCompare(b.day??'未知日期')||a.at-b.at).map(x=>x.id)
 from=day(order[0]);until=day(order.at(-1))
}
function rememberScroll(){
 const top=space.getBoundingClientRect().top
 const e=Array.from(space.querySelectorAll('article section[id]')).find(el=>el.getBoundingClientRect().bottom>top+12)
 return e?{id:e.id,y:e.getBoundingClientRect().top-top}:null
}
function restoreScroll(anchor){
 const el=anchor&&document.getElementById(anchor.id)
 if(el)space.scrollTop+=el.getBoundingClientRect().top-space.getBoundingClientRect().top-anchor.y
}
function beginWriting(){
 if(editing)return
 closePaper();closeList();$('#search').close()
 const anchor=space.scrollTop>20?rememberScroll():null
 timelineAnchor=synthesis.available()&&view==='time'?synthesis.currentEvent():null
 original=D
 D=structuredClone(D)
 items=D.items
 editing=true
 document.body.classList.add('writing-mode')
 mapKey=selected?l(selected):''
 refresh(mapKey)
 restoreScroll(anchor)
 if(view==='map'&&mapKey)detail.querySelector('.heading-field')?.focus({preventScroll:true})
}
function endWriting(doc){
 const anchor=space.scrollTop>20?rememberScroll():null
 if(doc){
   if(batch<0)session.full=doc
   else session.batches[batch]=doc
 }
 D=batch<0?session.full:session.batches[batch]
 original=null;editing=dirty=waiting=false;mapKey='';modified.clear()
 writer.edit()
 document.body.classList.remove('writing-mode')
 space.inert=detail.inert=false
 refreshOrder();rebuildQueue()
 past=chapterHistory()
 delete detail.dataset.item
 showOptions();refresh(focus?l(focus):'')
 if(timelineAnchor?.expanded){
   const answer=document.getElementById(timelineAnchor.id)?.querySelector('details')
   if(answer)answer.open=true
 }
 restoreScroll(timelineAnchor||anchor)
 timelineAnchor=null
 notify('reader-finished',{edited:!!D.edited})
}
document.addEventListener('input',e=>{
 const el=e.target
 if(!editing||!el.dataset.address)return
 const {address:key,prop}=el.dataset
 if(!synthesis.available()&&view!=='map')focus=key.startsWith('l')?+key.slice(1):0
 const {row}=atKey(D,key)
 row[prop]=el.value
 const patch=modified.get(key)??{}
 if(row[prop]===(atKey(original,key).row[prop]??''))delete patch[prop]
 else patch[prop]=row[prop]
 if(Object.keys(patch).length)modified.set(key,patch)
 else modified.delete(key)
 if(dirty!==!!modified.size){
   dirty=!!modified.size
   notify('reader-dirty',{dirty})
 }
 if(synthesis.available()&&prop==='title')synthesis.updateLabel(key,el.value)
 else if(view==='map'&&prop==='title'){
   const node=document.getElementById('key-'+key)
   const title=node?.querySelector(key==='root'?'strong':'.node-label')
   if(title)title.textContent=el.value
 }
})
// The field may belong to a different view (e.g. a blank root title while
// reading the timeline). Reveal it before reporting a validation problem.
function revealField(key,prop){
 writer.edit()
 const selector='[data-address="'+key+'"][data-prop="'+prop+'"]'
 if(synthesis.available())synthesis.reveal(key)
 else if(view==='map')selectForEdit(key==='conclusion'?'root':key)
 if(!$(selector)){
   if(key==='root')nav(0,'note')
   else{
     mapKey=key
     if(key.startsWith('p'))openSet.add(r(atKey(D,key).address.index))
     nav(key.startsWith('l')?+key.slice(1):0,'map')
   }
 }
 const input=$(selector)
 const group=input?.closest('details')
 if(group)group.open=true
 input?.focus()
}
function requestSave(){
 if(waiting||!editing)return
 const changes=[]
 for(const [key,values] of modified){
   for(const [prop,value] of Object.entries(values)){
     if(prop!=='lead'&&!value.trim()||prop==='title'&&/[\r\n]/.test(value)){
       revealField(key,prop)
       notify('reader-problem',{message:uiText(prop==='title'?'请填写单行标题。':prop==='day'?'请填写日期。':'正文不能为空。')})
       return
     }
   }
   changes.push({...atKey(D,key).address,...values})
 }
 if(!changes.length){endWriting();return}
 waiting=true
 space.inert=detail.inert=true
 notify('reader-save',{version:original.editVersion??0,changes})
}
window.addEventListener('message',event=>{
 if(event.source!==parent||event.data?.type!=='reader-command')return
 const {command,value}=event.data
 if(command==='info-status'){
   $('#info span').textContent=value
   $('#info').title=[uiText('整理详情'),value].filter(Boolean).join(' · ')
   return
 }
 if(command==='focus-info'){$('#info').focus({preventScroll:true});return}
 if(reviewBox.open)return
 if(command==='saved'){endWriting(value);return}
 if(command==='failed'){waiting=false;space.inert=detail.inert=false;return}
 if(waiting)return
 if(command==='begin')beginWriting()
 if(command==='save')requestSave()
 if(command==='discard')endWriting()
 if(command==='view'&&['note','map','time'].includes(value)&&view!==value){
   if(editing&&synthesis.available())return
   closePaper();closeList();$('#search').close()
   if(editing&&value==='map')mapKey=focus?l(focus):''
   if(synthesis.available())synthesis.showNotes(value)
   else nav(focus,value)
 }
 if(!editing&&command==='search')openSearch()
 if(!editing&&command==='local')displayPaper(null,true)
})
document.addEventListener('keydown',e=>{
 if(e.isComposing)return
 if(e.key==='Enter'&&e.target.matches('.heading-field')){
   e.preventDefault()
   const form=e.target.closest('.writing-item')
   const body=form?.querySelector('.body-field')
   if(body)body.focus()
   else{
     const fields=[...document.querySelectorAll('.writing')]
     fields[fields.indexOf(e.target)+1]?.focus()
   }
   return
 }
 if(!editing)return
 if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='s'){e.preventDefault();requestSave()}
 if(e.key==='Escape'&&mapKey&&view==='map')selectForEdit('')
 else if(e.key==='Escape'&&!$('#list').open)notify('reader-cancel')
},true)
