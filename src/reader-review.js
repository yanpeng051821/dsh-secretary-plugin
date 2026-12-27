// Only changes relative to the preceding batch in this edition belong here.
// Reading or comparing never writes a receipt. Saving always uses the host's edit API.
const reviewBox=$('#review')
let queue=[],reviewIndex=-1,reviewDraft=false,reviewDirty=false,reviewPending=false,reviewDiscard=false
const reviewRow=()=>queue[reviewIndex]
const reviewFields={title:'标题',body:'正文',day:'日期',facts:'核对要点',refs:'原会话位置',at:'起点'}
// For display only. A rewritten segment can renumber two adjacent entries.
// Match a renumbered item only when the content and evidence still match
// uniquely in both editions. This never transfers an edit.
let previousRows=new Map()
function alignPrevious(prior){
 const mapped=new Map()
 if(!prior)return mapped
 const unmatched=[],used=new Set()
 for(const item of Object.values(items)){
   const old=prior.items[item.id]
   if(old&&item.at===old.at){
     mapped.set(item.id,old)
     used.add(item.id)
   }else unmatched.push(item)
 }
 if(!unmatched.length)return mapped
 const unique=rows=>{
   const keyed=new Map()
   for(const x of rows){
     if(!x.refs?.length)continue
     const key=JSON.stringify([x.at,x.day,x.title,x.body,x.refs])
     keyed.set(key,keyed.has(key)?null:x)
   }
   return keyed
 }
 const available=unique(Object.values(prior.items).filter(x=>!used.has(x.id)))
 for(const [key,x] of unique(unmatched)){
   const old=available.get(key)
   if(x&&old&&unchangedItem(old,x))mapped.set(x.id,old)
 }
 return mapped
}
function rebuildQueue(){
 const prior=batch>0?session.batches[batch-1]:null
 previousRows=alignPrevious(prior)
 queue=[]
 if(!prior)return
 const previous=paths(prior)
 for(const [id,path] of paths(D)){
   const item=items[id],old=previousRows.get(id),was=previous.get(old?.id)
   const diff=old?Object.keys(reviewFields).filter(field=>!same(item[field],old[field])):[]
   const moved=!!was&&!same(path,was)
   const kind=!old?'新增':diff.length?'调整':moved?'移入':''
   if(kind)queue.push({id,item,path,was,old,diff,moved,kind})
 }
 // Removed entries have no current location, and their numeric ID may have
 // been reused. Preserve the old contents read-only and navigate by queue index.
 const retained=new Set(previousRows.values())
 for(const [id,path] of previous){
   const item=prior.items[id]
   if(!retained.has(item))queue.push({id,item,path,diff:[],removed:true,kind:'移除'})
 }
}
function reviewSummary(){
 return {changed:queue.length}
}
function reviewState(){
 notify('reader-review-state',{open:reviewBox.open,dirty:reviewDirty,waiting:reviewPending})
}
function openReview(){
 if(reviewBox.open){closeReview();return}
 if(!D||editing||waiting||!queue.length)return
 closeList();closePaper();$('#search').close()
 reviewIndex=0
 reviewBox.showModal()
 renderReview()
 reviewState()
}
function closeReview(){
 if(reviewPending||!reviewBox.open)return
 if(reviewDirty){askDiscard('close');return}
 if($('#list').open)closeList()
 reviewDraft=reviewDirty=reviewDiscard=false
 reviewBox.close()
 reviewBox.replaceChildren()
 reviewIndex=-1
 reviewState()
}
// Only offer fields that can round-trip through the normal text editor.
// Evidence, links and structural changes never enter the patch.
function restorable({old,diff}){
 if(!old)return []
 return diff.filter(key=>{
   const value=old[key]
   if(typeof value!=='string'||!value.trim()||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(value))return false
   if(key==='title')return value.length<=200&&!/[\n\r\u2028\u2029]/u.test(value)
   if(key==='body')return value.length<=100000
   return key==='day'&&/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)&&
     Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value
 })
}
function reviewControls(){
 if(reviewDiscard)return action('keep-writing','继续编辑')+action('discard-review','放弃修改')
 if(reviewDraft)return action('cancel-review','取消')+action('save-review','保存修改')
 const row=reviewRow()
 const arrows=queue.length<=1?'':'<div class="review-page">'+
   '<button data-do="review-prev" '+uiAttr('aria-label','上一处')+(reviewIndex===0?' disabled':'')+'>'+icon('left')+'</button>'+
   '<span>'+(reviewIndex+1)+' / '+queue.length+'</span>'+
   '<button data-do="review-next" '+uiAttr('aria-label','下一处')+(reviewIndex===queue.length-1?' disabled':'')+'>'+icon('right')+'</button></div>'
 return arrows+(row.removed?action('review-jump','查看上一版'):synthesis.available()?'':
    (restorable(row).length?action('restore-review','恢复上版'):'')+action('modify-review','修改'))
}
// Bound the diff to one short paragraph. Keep numbers together, and leave
// unchanged phrases between two edits unmarked. Longer rewrites stay as prose.
function pairedProse({old,item,diff}){
 const plain={now:paragraphs(item.body),before:old&&diff.includes('body')?paragraphs(old.body):''}
 if(!plain.before||Math.max(old.body.length,item.body.length)>500||/[\n\r\x60]/.test(old.body+item.body))return plain
 const words=value=>labelOnly(value).match(/[\da-z]+(?:[.,]\d+)*|./giu)||[]
 const a=words(old.body),b=words(item.body)
 // Longest common subsequence, at most 501 × 501 cells.
 const common=Array.from({length:a.length+1},()=>new Uint16Array(b.length+1))
 for(let i=a.length-1;i>=0;i--)for(let j=b.length-1;j>=0;j--)
   common[i][j]=a[i]===b[j]?1+common[i+1][j+1]:Math.max(common[i+1][j],common[i][j+1])
 if(common[0][0]<4||common[0][0]<Math.max(a.length,b.length)*.55)return plain
 let i=0,j=0,before='<p>',now='<p>'
 while(i<a.length||j<b.length){
   if(a[i]===b[j]){
     const text=esc(a[i++]);j++
     before+=text;now+=text
     continue
   }
   const x=i,y=j
   while(a[i]!==b[j]){
     if(j===b.length||i<a.length&&common[i+1][j]>=common[i][j+1])i++
     else j++
   }
   if(i>x)before+='<del>'+esc(a.slice(x,i).join(''))+'</del>'
   if(j>y)now+='<mark>'+esc(b.slice(y,j).join(''))+'</mark>'
 }
 return {now:now+'</p>',before:before+'</p>'}
}
function reviewDifference({old,diff,moved,was},before){
 if(!old)return ''
 const tags=diff.map(k=>reviewFields[k])
 const priorFacts=diff.includes('facts')?(old.facts||[]).filter(f=>!before||f.body!==old.body):[]
 if(moved)tags.unshift('目录')
 const brief=!before||before.length<480
 return '<details class="review-diff"'+(brief&&!reviewDraft?' open':'')+'><summary>'+ui('上一版')+' · '+tags.map(ui).join(ui('、'))+'</summary>'+
   (moved?'<div class="review-trail">'+esc(pathText(was))+'</div>':'')+
   (diff.includes('day')?'<div class="review-trail">'+dateText(old.day)+'</div>':'')+
   (diff.includes('title')?'<strong>'+esc(labelOnly(old.title))+'</strong>':'')+
   before+
   (priorFacts.length?'<details class="review-facts"><summary>'+ui('上版要点')+' · '+priorFacts.length+'</summary><ul>'+priorFacts.map(f=>'<li>'+esc(labelOnly(f.body))+'</li>').join('')+'</ul></details>':
      !before&&diff.includes('facts')?'<p>'+ui('上一版没有核对要点。')+'</p>':'')+
   (diff.includes('refs')?'<p>'+ui('原会话位置')+' '+old.refs.filter(Number.isSafeInteger).map(n=>'#'+n).join(' ')+'</p>':'')+
   (diff.includes('at')?'<p>'+ui('原起点')+' #'+esc(old.at)+'</p>':'')+'</details>'
}
function reviewContent(row){
 const {item:x,path,removed}=row,{now,before}=pairedProse(row)
 const crumb=[...new Set(path.filter(s=>s&&s!==x.title))].map(t=>esc(labelOnly(t))).join(' › ')
 const text=reviewDraft?'<div class="writing-item">'+itemFields(x)+'</div>':
  '<h3>'+esc(labelOnly(x.title))+'</h3><div class="review-prose">'+now+'</div>'
 const trail=[removed&&ui('上一版'),!reviewDraft&&dateText(x.day),crumb].filter(Boolean).join('　')
 return '<div class="review-trail">'+trail+'</div>'+text+(removed?'':reviewDifference(row,before)+checks(x)+
   (!reviewDraft?'<div>'+action('review-jump',icon('note',14)+ui('在笔记中查看'))+'</div>':''))
}
function renderReview(focusAction=''){
 if(!reviewRow())return
 const scrollTop=reviewBox.querySelector('.review-body>nav')?.scrollTop||0
 const single=queue.length===1
 reviewBox.classList.toggle('single',single)
 const choices=queue.map(({item,kind},i)=>
   '<button data-update="'+i+'" data-kind="'+kind+'"'+(i===reviewIndex?' aria-current="true"':'')+(reviewDraft?' disabled':'')+'>'+
     '<span>'+esc(labelOnly(item.title))+'</span><small>'+ui(kind)+'</small></button>').join('')
 const options=queue.map(({item,kind},i)=>'<option value="'+i+'"'+(i===reviewIndex?' selected':'')+'>'+
   uiText(kind)+' · '+esc(labelOnly(item.title))+'</option>').join('')
 reviewBox.innerHTML=
   '<div class="review-head"><h2 id="review-title">'+ui(synthesis.available()?'引用内容更新':'本次更新')+'</h2><span>'+ui(single?reviewRow().kind:queue.length+' 处')+'</span>'+
    (!reviewDraft?action('changes','版本对照'):'')+action('close-review',icon('x',18),'关闭更新')+'</div>'+
   '<div class="review-body">'+(single?'':'<nav '+uiAttr('aria-label','更新内容')+'>'+choices+'</nav>'+
    '<select '+uiAttr('aria-label','选择更新')+(reviewDraft?' disabled':'')+'>'+options+'</select>')+
    '<div class="review-main"><div id="review-content" tabindex="0"></div>'+
    '<div class="review-message" role="status" hidden></div>'+
    '<div class="review-actions"></div></div></div>'
 if(!single)reviewBox.querySelector('.review-body>nav').scrollTop=scrollTop
 renderReviewContent(focusAction)
}
function renderReviewContent(focusAction){
 const active=reviewRow(),content=$('#review-content')
 content.setAttribute('style',color(active.removed?0:locate(active.id).i))
 content.innerHTML=reviewContent(active)
 content.scrollTop=0
 reviewBox.querySelector('.review-actions').innerHTML=reviewControls()
 reviewBox.querySelector('[aria-current]')?.scrollIntoView({block:'nearest'})
 const preferred=reviewDraft?content.querySelector('.body-field'):reviewBox.querySelector('[data-do="'+focusAction+'"]:enabled')
 const target=preferred||content
 target.focus({preventScroll:true})
}
function reviewMessage(text,role='status'){
 const label=reviewBox.querySelector('.review-message')
 label.setAttribute('role',role)
 setUI(label,text)
 label.hidden=!text
}
function askDiscard(action='cancel'){
 reviewDiscard=action
 reviewMessage('修改尚未保存。')
 reviewBox.querySelector('.review-actions').innerHTML=reviewControls()
 reviewBox.querySelector('[data-do="keep-writing"]').focus()
}
function reviewEdits(){
 const patch={}
 for(const el of reviewBox.querySelectorAll('[data-prop]')){
   const key=el.dataset.prop
   if(el.value!==(reviewRow().item[key]??'')&&!(key==='day'&&!el.value&&reviewRow().item.day==='未知日期'))patch[key]=el.value
 }
 return patch
}
function setReviewDraft(state){
 reviewDirty=reviewDiscard=false
 reviewDraft=state
 renderReview('modify-review')
 reviewState()
}
function restorePrevious(){
 const row=reviewRow(),keys=restorable(row)
 if(!keys.length)return
 setReviewDraft(true)
 for(const key of keys)reviewBox.querySelector('[data-prop="'+key+'"]').value=row.old[key]
 reviewDirty=!!Object.keys(reviewEdits()).length
 reviewMessage('已填入上版的'+keys.map(k=>reviewFields[k]).join('、')+'。保存后生效。')
 reviewState()
}
function writeReview(){
 if(reviewPending||!reviewDraft||reviewRow().removed)return
 const {id}=reviewRow(),edits=reviewEdits()
 if(!Object.keys(edits).length){setReviewDraft(false);return}
 for(const [key,value] of Object.entries(edits)){
   if(!value.trim()||key==='title'&&/[\r\n]/.test(value)){
     reviewMessage(key==='title'?'请填写单行标题。':key==='day'?'请选择日期。':'正文不能为空。','alert')
     reviewBox.querySelector('[data-prop="'+key+'"]').focus()
     return
   }
 }
 reviewPending=true
 reviewMessage('')
 reviewBox.setAttribute('aria-busy','true')
 reviewBox.inert=true
 reviewState()
 notify('reader-review-save',{changes:[{kind:'item',id,...edits}],version:D.editVersion??0,reviewVersion:D.reviewVersion??0})
}
function finishReview(command,value){
 if(!reviewBox.open||!reviewPending)return
 reviewPending=false
 reviewBox.removeAttribute('aria-busy')
 reviewBox.inert=false
 if(command==='review-failed'){
   reviewMessage(value||'保存失败，请稍后重试。','alert')
   reviewBox.querySelector('.body-field').focus({preventScroll:true})
   reviewState()
   return
 }
 const {id}=reviewRow(),oldIndex=reviewIndex
 session.batches[batch]=D=value
 const scroll=rememberScroll()
 refreshOrder();rebuildQueue();past=chapterHistory()
 delete detail.dataset.item
 showOptions();refresh(focus?l(focus):'')
 restoreScroll(scroll)
 reviewDirty=false
 if(!queue.length){closeReview();return}
 const index=queue.findIndex(r=>!r.removed&&r.id===id)
 reviewIndex=index>=0?index:Math.min(oldIndex,queue.length-1)
 setReviewDraft(false)
 reviewMessage(index>=0?'修改已保存。':'修改已保存，该节与上一版相同。')
}
function moveReview(index,focusAction){
 if(!queue[index]||reviewDraft||reviewPending)return
 reviewIndex=index
 reviewBox.querySelector('[aria-current]')?.removeAttribute('aria-current')
 reviewBox.querySelector('[data-update="'+index+'"]').setAttribute('aria-current','true')
 reviewBox.querySelector('select').value=String(index)
 reviewMessage('')
 renderReviewContent(focusAction)
}
reviewBox.addEventListener('input',e=>{
 if(!reviewDraft||!e.target.dataset.prop)return
 const next=!!Object.keys(reviewEdits()).length
 if(next!==reviewDirty){reviewDirty=next;reviewState()}
 if(reviewDiscard){
   reviewDiscard=false
   reviewBox.querySelector('.review-actions').innerHTML=reviewControls()
 }
 reviewMessage('')
})
reviewBox.addEventListener('change',e=>{
 if(e.target.matches('select'))moveReview(+e.target.value)
})
reviewBox.addEventListener('click',e=>{
 const b=e.target.closest('button')
 if(!b||reviewPending)return
 const cmd=b.dataset.do
 if(b.dataset.update!==undefined)moveReview(+b.dataset.update)
 if(cmd==='review-next')moveReview(reviewIndex+1,cmd)
 if(cmd==='review-prev')moveReview(reviewIndex-1,cmd)
 if(cmd==='close-review')closeReview()
 if(cmd==='review-jump'){
   const {id,removed}=reviewRow()
   closeReview()
   if(removed)activate(index,batch-1,'note',id)
   else nav(id,'note')
 }
 if(cmd==='restore-review')restorePrevious()
 if(cmd==='modify-review')setReviewDraft(true)
 if(cmd==='cancel-review'){if(reviewDirty)askDiscard();else setReviewDraft(false)}
 if(cmd==='keep-writing'){
   reviewDiscard=false
   const actions=reviewBox.querySelector('.review-actions')
   actions.innerHTML=reviewControls()
   reviewMessage('')
   reviewBox.querySelector('.body-field').focus()
 }
 if(cmd==='discard-review'){
   if(reviewDiscard==='close'){reviewDirty=false;closeReview()}
   else setReviewDraft(false)
 }
 if(cmd==='save-review')writeReview()
})
reviewBox.addEventListener('cancel',e=>{
 e.preventDefault()
 if(reviewPending)return
 if(reviewDiscard)reviewBox.querySelector('[data-do=keep-writing]').click()
 else if(reviewDraft&&!reviewDirty)setReviewDraft(false)
 else closeReview()
})
reviewBox.addEventListener('keydown',e=>{
 if(e.isComposing||reviewPending)return
 if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='s'){
   e.preventDefault()
   if(reviewDraft&&!reviewDiscard)writeReview()
 }
 if(reviewDraft||e.target.matches('select,input,textarea'))return
 if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
   e.preventDefault()
   moveReview(reviewIndex+(e.key==='ArrowLeft'?-1:1))
 }
})
window.addEventListener('message',e=>{
 if(e.source!==parent||e.data?.type!=='reader-command')return
 const {command,value}=e.data
 if(command==='review')openReview()
 if(['review-saved','review-failed'].includes(command))finishReview(command,value)
})
