// Session documents are supplied by the host, scoped to the current edition.
// Embedded and user-picked files have no host identity and can only be downloaded.
function paperLinks(ids){
 const related=new Set(ids)
 return files.map((file,i)=>file.ids.some(id=>related.has(id))?attachment(file,i):'').join('')
}
function attachments(value){
 const ids=[...new Set((Array.isArray(value)?value:[value]).filter(Number.isSafeInteger))]
 const html=paperLinks(ids)
 return '<div class="attachments" '+uiAttr('aria-label','相关文稿')+' data-sections="'+ids.join(',')+'"'+(html?'':' hidden')+'>'+html+'</div>'
}
function paperBadge(id){
 return files.some(file=>file.ids.includes(id))?'<span class="attached" '+uiAttr('aria-label','附有文稿')+'>'+icon('attach',14)+'</span>':''
}
const papers=(()=>{
 const body=$('#fileBody'),editor=$('#paperEditor'),foot=$('#paperFoot')
 const toolbar=markdownTools(()=>body.querySelector('textarea'))
 editor.append(toolbar)
 let listTop=0
 let current=null,draft=null,pending=false,confirm=null,issue='',loading=false,last=''
 function dirty(){return !!draft&&draft.value!==draft.defaultValue}
 function sync(){
  const state={open:dialog.open,dirty:dirty(),waiting:pending}
  const key=JSON.stringify(state)
  if(last!==key){last=key;notify('reader-document-state',state)}
  for(const button of dialog.querySelectorAll('#fileBack,[data-do=closeFile],[data-do=cancelPaper]'))button.disabled=pending
  if(draft){
   draft.readOnly=pending||!!confirm
   editor.inert=pending||!!confirm
   const save=$('#paperSave')
   if(save)save.disabled=pending||(!state.dirty&&current.id!=null)
  }
 }
 function receive(value){
  const legacy=(Array.isArray(D.docFiles)?D.docFiles:[]).map(documentRecord).filter(Boolean)
  const incoming=[]
  for(const f of value?.files||[]){
   const record=documentRecord(f)
   if(!record||record.format!=='MD'||typeof f.id!=='string'||!f.id||!Number.isSafeInteger(f.version)||f.version<0)continue
   incoming.push({...record,id:f.id,version:f.version})
  }
  // Keep non-Markdown attachments and legacy editions without a host copy.
  loading=!value&&session.externalLibrary===true
  files=incoming.concat(legacy.filter(f=>f.format!=='MD'||!loading&&!incoming.some(other=>other.name===f.name)))
  issue=typeof value?.issue==='string'?value.issue:''
  $('#docCount').textContent=files.length||'!'
  $('#docs').hidden=session.externalLibrary===true||!files.length
  if(!value)return
  // The reply can arrive after the user has opened an answer. Update just the
  // related links, keeping expanded answers, scroll position and edits intact.
  for(const slot of document.querySelectorAll('.attachments[data-sections]')){
   const html=paperLinks(slot.dataset.sections.split(',').map(Number))
   slot.innerHTML=html
   slot.hidden=!html
  }
  for(const node of space.querySelectorAll('.node.entry')){
   node.querySelector('.attached')?.remove()
   node.lastElementChild?.insertAdjacentHTML('beforebegin',paperBadge(+node.dataset.key.slice(1)))
  }
  if($('#search').open)results()
  if(dialog.open&&!current&&!$('#paperError'))open(null)
 }
 function open(file,local=false){
  const previous=current, returning=!file&&previous&&files.includes(previous)
  const position=file&&file===current?scrollRatio():0
  if(!dialog.open)listTop=0
  else if(file&&body.querySelector('.library'))listTop=body.scrollTop
  fileRequest++
  current=file
  draft=confirm=null
  editor.hidden=foot.hidden=true
  foot.replaceChildren()
  const heading=$('#fileTitle')
  if(file){
   delete heading.dataset.ui
   delete heading.dataset.uiTitle
   heading.title=heading.textContent=file.name
  }else{
   const label=local?'打开本机文稿':loading?'文档库':'文档库 · '+files.length+' 份'
   setUI(heading,label)
   setUI(heading,label,'title')
  }
  $('#fileBack').hidden=!file||!files.includes(file)
  $('#fileTools').innerHTML=file?fontTools()+(file.format==='MD'?'<button data-do="editPaper" '+uiAttr('aria-label','编辑文稿')+'>'+icon('edit')+'</button>':''):''
  if(file){
   body.innerHTML='<div class="paper'+(file.format==='CSV'?' wide':'')+'">'+preview(file)+'</div>'
  }else if(local){
   body.innerHTML='<div class="library"><p class="muted">'+ui('Markdown、纯文本、CSV 或 JSON，最大 1 MB。编辑 Markdown 后可下载副本。')+'</p>'+
    '<button class="load" data-do="pick">'+icon('file')+ui('选择文件')+'</button><div id="paperError" role="alert"></div></div>'
  }else{
   const hint=issue||(loading?'正在加载文稿…':!files.length?'这个版本还没有文稿。':'')
   body.innerHTML='<div class="library">'+(hint?'<p class="muted" role="status">'+ui(hint)+'</p>':'')+files.map(attachment).join('')+'</div>'
  }
  if(!dialog.open)dialog.showModal()
  scaleText()
  body.scrollTop=file?position*(body.scrollHeight-body.clientHeight):listTop
  const back=returning&&body.querySelector('[data-file="'+files.indexOf(previous)+'"]')
  ;(back||body).focus({preventScroll:true})
  if(back)back.scrollIntoView({block:'nearest'})
  sync()
 }
 function close(){
  if(!dialog.open)return
  fileRequest++
  dialog.close()
  current=draft=confirm=null
  $('#filePick').value=''
  body.replaceChildren()
  $('#fileTools').replaceChildren()
  foot.replaceChildren()
  sync()
 }
 function leave(next){
  if(pending)return
  if(!dirty()){next();return}
  confirm=next
  foot.innerHTML='<span role="alert">'+ui('文稿有未保存的修改。')+'</span>'+action('keepPaper','继续编辑')+action('discardPaper','放弃修改')
  sync()
  foot.querySelector('button').focus()
 }
 function actions(message=''){
  const owned=current.id!=null
  foot.innerHTML='<span role="status"></span>'+action('cancelPaper','取消')+
   '<button id="paperSave" data-do="savePaper" title="⌘ / Ctrl + S">'+ui(owned?'保存副本':'下载副本')+'</button>'
  setUI(foot.querySelector('span'),message||(owned?'仅保存到秘书的本机副本。':'下载副本，保留原文件。'))
  sync()
 }
 function scrollRatio(){
  const el=draft&&!draft.hidden?draft:body
  return el.scrollTop/Math.max(1,el.scrollHeight-el.clientHeight)
 }
 function toggle(reading,position=scrollRatio()){
  if(!draft||confirm||pending)return
  const paper=body.querySelector('.paper')
  $('#paperSource').setAttribute('aria-pressed',!reading)
  $('#paperPreview').setAttribute('aria-pressed',reading)
  paper.hidden=!reading
  draft.hidden=reading
  toolbar.style.visibility=reading?'hidden':''
  if(reading){
   paper.innerHTML=preview({...current,text:draft.value})
   body.scrollTop=position*(body.scrollHeight-body.clientHeight)
  }else{
   draft.focus({preventScroll:true})
   draft.scrollTop=position*(draft.scrollHeight-draft.clientHeight)
  }
 }
 function edit(){
  if(!current||current.format!=='MD'||draft)return
  $('#fileTools').innerHTML=fontTools()
  scaleText()
  const position=scrollRatio()
  draft=document.createElement('textarea')
  setUI(draft,'文稿正文','aria-label')
  draft.spellcheck=false
  draft.defaultValue=current.text.replace(/\r\n?/g,'\n')
  draft.oninput=sync
  body.append(draft)
  editor.hidden=foot.hidden=false
  actions()
  toggle(false,position)
 }
 function save(){
  if(!draft||pending||confirm)return
  const text=draft.value
  if(current.id==null){
   if(new TextEncoder().encode(text).length>1048576){actions('副本超过 1 MB，请缩短后再下载。');return}
   notify('reader-document-download',{name:current.name.replace(/\.markdown$/i,'.md'),text})
   current.text=text
   open(current)
  }else if(dirty()){
   if(text.length>500000){actions('文稿超过 50 万字符，请缩短后再保存。');return}
   pending=true
   actions('正在保存…')
   notify('reader-document-save',{id:current.id,version:current.version,text})
  }
 }
 function result(value){
  if(!pending||value.id!==current.id)return
  pending=false
  if(value.issue||typeof value.text!=='string'||!Number.isSafeInteger(value.version)||value.version<=current.version){
   actions(value.issue||'保存失败，修改已保留。')
   return
  }
  const updated=files.find(f=>f.id===current.id)||current
  updated.version=value.version
  updated.text=value.text
  open(updated)
 }
 function click(cmd){
  if(cmd==='editPaper')edit()
  if(cmd==='savePaper')save()
  if(cmd==='cancelPaper')leave(()=>open(current))
  if(cmd==='keepPaper'){confirm=null;actions();toggle(false)}
  if(cmd==='discardPaper')confirm?.()
  if(cmd==='library')leave(()=>open(null))
  if(cmd==='closeFile')leave(close)
 }
 $('#paperSource').onclick=()=>toggle(false)
 $('#paperPreview').onclick=()=>toggle(true)
 dialog.oncancel=e=>{
  e.preventDefault()
  if(confirm)click('keepPaper')
  else leave(close)
 }
 dialog.addEventListener('keydown',e=>{
  if(!e.isComposing&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'){
   e.preventDefault()
   save()
  }
 })
 window.addEventListener('message',e=>{
  if(e.source!==parent||e.data?.type!=='reader-command')return
  const {command,value}=e.data
  if(dialog.open&&(dirty()||pending)&&['begin','view','review','search','local','library'].includes(command)){
   e.stopImmediatePropagation()
   return
  }
  if(command==='library'&&!editing&&!reviewBox.open&&!waiting&&D){open(null);return}
  if(!value||value.batch!==batch)return
  if(command==='documents'&&Array.isArray(value.files))receive(value)
  if(command==='document-result')result(value)
 },true)
 return {receive,open,close,click}
})()
function displayPaper(file,local=false){papers.open(file,local)}
function closePaper(){papers.close()}
