// Keep outline addresses independent of Markdown so a new heading in a
// paragraph can never reassign a question's citations.
const formats=[
 ['heading','小标题','M5 5v14M15 5v14M5 12h10M19 13l2-1v7'],
 ['bold','加粗','M6 4h7a4 4 0 1 1 0 8H6zm0 8h8a4 4 0 1 1 0 8H6z'],
 ['italic','斜体','M10 4h9M5 20h9M15 4 9 20'],
 ['strike','删除线','M18 7c-1-5-12-5-12 0 0 2 1 3 3 4m8 2c5 7-8 10-11 4M3 12h18'],
 ['quote','引用','M4 7h6v6H4zm0 11c4 0 6-2 6-5m4-6h6v6h-6zm0 11c4 0 6-2 6-5'],
 ['bullets','无序列表','M9 5h12M9 12h12M9 19h12M3 5h1m-1 7h1m-1 7h1'],
 ['ordered','有序列表','M10 7h11m-11 10h11M3 5l1.5-1v6m-2 5c1-3 5-1 3 1L2 20h4'],
 ['inline','行内代码','M7 7l-5 5 5 5m10-10 5 5-5 5M14 4l-4 16'],
 ['fence','代码块','M3 4h18v16H3zM10 9l-3 3 3 3m4-6 3 3-3 3'],
 ['table','表格','M3 4h18v16H3zM3 9h18M3 14h18M11 9v11']
]
function formatSelection(input,kind){
 if(!input||input.readOnly||input.disabled||input.closest('[inert]'))return
 const value=input.value
 let start=input.selectionStart,end=input.selectionEnd
 let selected=value.slice(start,end),offset=0,size=0,insert=''
 const wrap={bold:'**',italic:'*',strike:'~~',inline:'`'}[kind]
 if(wrap){
   if(start>=wrap.length&&value.slice(start-wrap.length,start)===wrap&&value.slice(end,end+wrap.length)===wrap){
     start-=wrap.length;end+=wrap.length;insert=selected
   }else{
     offset=wrap.length
     selected||=uiText(kind==='inline'?'代码':'文字')
     insert=wrap+selected+wrap
   }
   size=selected.length
 }else if(kind==='fence'||kind==='table'){
   const prefix=start&&value[start-1]!=='\n'?'\n':''
   const suffix=end<value.length&&value[end]!=='\n'?'\n':''
   const border=kind==='fence'?'`'.repeat((selected.match(/`+/g)||[]).reduce((n,run)=>Math.max(n,run.length+1),3))+'\n':'| '
   selected||=uiText(kind==='fence'?'代码':'列名')
   insert=prefix+border+selected+(kind==='fence'?'\n'+border.trim():' | '+uiText('列名')+' |\n| --- | --- |\n| '+uiText('内容')+' | '+uiText('内容')+' |')+suffix
   offset=prefix.length+border.length;size=selected.length
 }else{
   start=start?value.lastIndexOf('\n',start-1)+1:0
   if(end>start&&value[end-1]==='\n')end--
   end=value.indexOf('\n',end)
   if(end<0)end=value.length
   const lines=value.slice(start,end).split('\n')
   const pattern={heading:/^#{1,6} /,quote:/^> /,bullets:/^[-*+] /,ordered:/^\d+\. /}[kind]
   const remove=lines.every(line=>pattern.test(line))
   insert=lines.map((line,i)=>remove?line.replace(pattern,''):
     ({heading:'## ',quote:'> ',bullets:'- ',ordered:(i+1)+'. '})[kind]+line).join('\n')
   offset=insert.length
 }
 if(input.maxLength>=0&&value.length+insert.length-(end-start)>input.maxLength)return
 input.focus({preventScroll:true})
 input.setSelectionRange(start,end)
 // Native editing keeps the replacement in the textarea's undo history.
 if(!document.execCommand('insertText',false,insert)){
   input.setRangeText(insert,start,end,'end')
   input.dispatchEvent(new Event('input',{bubbles:true}))
 }
 input.setSelectionRange(start+offset,start+offset+size)
}
function markdownTools(getTarget){
 const bar=document.createElement('div')
 bar.className='md-tools'
 bar.setAttribute('role','group')
 setUI(bar,'Markdown 格式','aria-label')
 for(const [kind,label,d] of formats){
   const b=document.createElement('button')
   b.type='button';setUI(b,label,'title');setUI(b,label,'aria-label')
   b.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="'+(kind==='bold'?2.7:1.75)+'"><path d="'+d+'"/></svg>'
   b.onmousedown=e=>e.preventDefault()
   b.onclick=()=>formatSelection(getTarget(),kind)
   bar.append(b)
 }
 return bar
}
document.addEventListener('keydown',e=>{
 const input=e.target
 if(e.isComposing||e.altKey||e.shiftKey||!(e.ctrlKey||e.metaKey)||!input.matches('main .body-field,#papers textarea'))return
 const kind={b:'bold',i:'italic'}[e.key.toLowerCase()]
 if(kind){e.preventDefault();formatSelection(input,kind)}
})
const writer=(()=>{
 const main=$('main')
 const bar=document.createElement('div')
 bar.className='md-bar'
 bar.innerHTML='<div class="seg" role="group" '+uiAttr('aria-label','编辑视图')+'><button aria-pressed="true">Markdown</button><button aria-pressed="false">'+ui('预览')+'</button></div>'
 main.before(bar)
 const [source,preview]=bar.querySelectorAll('button')
 let active=null,reading=false
 function target(){
   if(active?.isConnected)return active
   const top=main.getBoundingClientRect().top
   return Array.from(main.querySelectorAll('.body-field')).find(t=>t.getBoundingClientRect().bottom>top)
 }
 const controls=markdownTools(target)
 bar.append(controls)
 main.addEventListener('focusin',e=>{
   if(e.target.matches('.body-field'))active=e.target
   if(e.target.matches('.heading-field'))active=e.target.closest('.writing-item')?.querySelector('.body-field')
 })
 function sync(){
   for(const field of main.querySelectorAll('.writing')){
     if(!reading){
       field.hidden=false
       continue
     }
     if(field.hidden)continue
     const copy=document.createElement('div')
     copy.className='md-rendered'
     if(field.matches('.body-field'))copy.innerHTML=paragraphs(field.value)
     else copy.textContent=field.value
     field.hidden=true
     field.after(copy)
   }
 }
 function toggle(next){
   if(waiting||next===reading)return
   const anchor=space.scrollTop>16?rememberScroll():null
   reading=next
   source.setAttribute('aria-pressed',!next)
   preview.setAttribute('aria-pressed',next)
   controls.inert=next
   main.classList.toggle('md-reading',next)
   main.querySelectorAll('.md-rendered').forEach(el=>el.remove())
   sync()
   if(!next&&active?.isConnected)active.focus({preventScroll:true})
   restoreScroll(anchor)
 }
 source.onclick=()=>toggle(false)
 preview.onclick=()=>toggle(true)
 return {sync:()=>{if(reading)sync()},edit:()=>toggle(false),previewing:()=>reading}
})()
