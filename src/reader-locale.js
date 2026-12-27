// Only interface text is registered here. Updating these bindings in place keeps
// document names, Markdown, selection, undo history and open dialogs untouched.
const readerEnglish={
 "暂时无法读取原会话中的文稿。已保存的本机副本仍可打开。": "Source documents are unavailable. You can still open saved local copies.",
 "文档库读取失败，请重新打开笔记后重试。": "Could not load documents. Reopen your notes and try again.",
 "文稿超过 50 万字符，请先精简正文。": "Shorten the document to 500,000 characters or fewer.",
 "本版笔记中没有这份文稿": "This document is missing from this version.",
 "其他窗口已保存新版，请保留本页修改后重新打开文稿。": "Another window saved a newer version. Copy your edits before reopening the document.",
 "未能保存，请重试。": "Could not save. Try again.",
 '选择整理版本':'Choose a version','整理详情':'Note details','阅读文稿':'Read documents','会话文稿':'Session documents','文稿':'Documents',
 '小节详情':'Section details','返回文档库':'Back to documents','关闭文稿':'Close document','文稿编辑视图':'Document editor view',
 '文稿 Markdown':'Document Markdown','预览文稿':'Preview document','预览':'Preview','关闭':'Close',
 '搜索当前版本':'Search this version','搜专题、问答、正文或 #编号':'Search topics, Q&A, text or #ID',
 '搜索专题、问答、标题、正文、核对要点或 #编号':'Search topics, Q&A, titles, text, key points or #ID','关闭搜索':'Close search',
 '全量对照':'Full comparison','首次整理':'First version','最新版':'Latest version','第 {n} 版':'Version {n}',
 '按日期':'By date','按时间':'By time','未知日期':'Undated','目录':'Contents','讨论日期':'Dates','讨论时间线':'Discussion timeline',
 '时间线':'Timeline','导图':'Map','专题目录':'Topics','专题导图':'Topic map','全篇导图':'Full map','读专题':'Read topic','自由画布':'Canvas',
 '展开回答':'Show answer','收起回答':'Hide answer','至':'to','在笔记中阅读':'Read in notes','在笔记中读':'Read in notes',
 '按首次讨论日期排列':'By first discussion date','结论依据':'Sources for this summary','整理结论':'Summary','引用依据':'Sources',
 '关联小节':'Related sections','引用详情':'Source details','返回列表':'Back to list','原会话位置':'Session references','小节分页':'Section pages',
 '上一页':'Previous','下一页':'Next','上一条':'Previous','下一条':'Next','看前后讨论':'View timeline',
 '依据 {n} 节':'Sources ({n})','关联 {n} 节':'Related ({n})','{n} 条问答':n=>n+' Q&A'+(n===1?'':'s'),
 '{n} 个专题':n=>n+' topic'+(n===1?'':'s'),'{n} 章':n=>n+' chapter'+(n===1?'':'s'),
 '{n} 节':n=>n+' section'+(n===1?'':'s'),'{n} 条主线':n=>n+' theme'+(n===1?'':'s'),
 '问题 {n}':'Question {n}','回答 {n}':'Answer {n}','查看原会话 #{n}':'View session message #{n}',
 '笔记标题':'Note title','方向标题':'Group title','专题标题':'Topic title','主线标题':'Theme title','章节标题':'Chapter title',
 '小节标题':'Section title','小节正文':'Section text','导读（可选）':'Introduction (optional)','小节标题与导读':'Section title and introduction',
 '编辑笔记':'Edit note','编辑主线':'Edit theme','编辑章节':'Edit chapter','编辑小节':'Edit section','编辑笔记标题':'Edit note title',
 '标题':'Title','正文':'Text','日期':'Date','起点':'Starting point','核对要点':'Key points',
 '请填写单行标题。':'Enter a single-line title.','请填写日期。':'Enter a date.','请选择日期。':'Choose a date.','正文不能为空。':'Enter some text.',
 '小标题':'Heading','加粗':'Bold','斜体':'Italic','删除线':'Strikethrough','引用':'Quote','无序列表':'Bulleted list','有序列表':'Numbered list',
 '行内代码':'Inline code','代码块':'Code block','表格':'Table','Markdown 格式':'Markdown formatting','编辑视图':'Editor view',
 '代码':'code','文字':'text','列名':'Heading','内容':'Cell',
 '相关文稿':'Related documents','附有文稿':'Document attached','已隐去的地址':'Redacted address','编辑文稿':'Edit document','文稿正文':'Document text',
 '文档库':'Documents','文档库 · {n} 份':'Documents · {n}','打开本机文稿':'Open local document','选择文件':'Choose file',
 'Markdown、纯文本、CSV 或 JSON，最大 1 MB。编辑 Markdown 后可下载副本。':'Open Markdown, plain text, CSV or JSON up to 1 MB. Download a copy after editing Markdown.',
 '正在加载文稿…':'Loading documents…','这个版本还没有文稿。':'No documents in this version.','文稿有未保存的修改。':'This document has unsaved changes.',
 '继续编辑':'Keep editing','放弃修改':'Discard changes','取消':'Cancel','保存副本':'Save a copy','下载副本':'Download a copy',
 '仅保存到秘书的本机副本。':'Changes stay in the Secretary’s local copy.','下载副本，保留原文件。':'Download a copy and keep the original.',
 '副本超过 1 MB，请缩短后再下载。':'Shorten the copy to 1 MB or less to download it.',
 '文稿超过 50 万字符，请缩短后再保存。':'Shorten the document to 500,000 characters or fewer to save it.',
 '正在保存…':'Saving…','保存失败，修改已保留。':'Couldn’t save. Your edits are still here.',
 '这份文稿没有正文。':'This document is empty.','文稿较长，已切换为纯文本。':'Showing this long document as plain text.',
 '表格过大或引号没有闭合，已切换为纯文本。':'Showing plain text because the table is too large or has unclosed quotes.',
 'JSON 格式有误，已切换为纯文本。':'Showing plain text because the JSON is invalid.',
 '文件超过 1 MB，请选择较小的文稿。':'Choose a file no larger than 1 MB.',
 '请选择 .md、.markdown、.txt、.csv 或 .json 文件。':'Choose a .md, .markdown, .txt, .csv or .json file.',
 '请使用 UTF-8 编码的文本文件。':'Choose a UTF-8 text file.','文稿未能读取，请重新选择文件。':'Couldn’t read this file. Choose it again.',
 '减小字号':'Decrease text size','增大字号':'Increase text size','缩小':'Zoom out','放大':'Zoom in','章节列表':'Chapters',
 '加宽阅读区':'Widen reading pane','还原阅读宽度':'Restore reading width','关闭详情':'Close details','总览':'Overview',
 '查看整理结论':'View summary','回到总览':'Back to overview','转到笔记':'Go to notes','回到顶部':'Back to top',
 '收起正文':'Hide text','展开正文':'Show text','收起全部':'Collapse all','展开全部':'Expand all',
 '按日期排列，可点主线名回到导图':'Select a theme to return to the map.',
 '按目录阅读，点击小节旁的「导图」查看所在分支':'Select Map beside a section to see its branch.',
 '点击分支展开，点击小节读正文':'Select a branch to expand it or a section to read it','拖动画布平移':'Drag to pan',
 '点标题编辑，点加减号展开或收起':'Select a title to edit. Use + and − to expand or collapse.',
 '未找到匹配的内容':'No matches found','篇首':'Introduction','原目录':'Previous outline',
 '按执行环境归入此处，位置仅供检索。':'Grouped by environment for reference.',
 '历史记录':'History','按当时的记录排列，后续可能有更正。':'Listed as recorded. Later entries may include corrections.',
 '旧笔记中的阶段性判断可能已被更正。请以正文中的后续处理为准。':'Earlier conclusions may have changed. Check the latest updates in the note.',
 '新增':'Added','调整':'Changed','移入':'Moved','移除':'Removed','保留':'Unchanged',
 '保存修改':'Save changes','上一处':'Previous change','下一处':'Next change','查看上一版':'View previous version',
 '恢复上版':'Restore previous','修改':'Edit','上一版':'Previous version','上版要点':'Previous key points',
 '上一版没有核对要点。':'The previous version had no key points.','原起点':'Previous starting point','在笔记中查看':'View in notes',
 '引用内容更新':'Source updates','本次更新':'Changes','版本对照':'Compare versions','关闭更新':'Close changes','更新内容':'Changes','选择更新':'Select change',
 '修改尚未保存。':'You have unsaved changes.','保存失败，请稍后重试。':'Couldn’t save. Try again later.',
 '修改已保存。':'Changes saved.','修改已保存，该节与上一版相同。':'Saved. This section matches the previous version.',
 '并入章节':'Merged chapter','拆分章节':'Split chapter','调整主线':'Moved to another theme','调整章名':'Renamed chapter',
 '已有小节的位置未变。':'No existing sections moved.','目录调整':'Outline changes','内容未变':'Text unchanged',
 '其中 {n} 节内容调整':n=>n+' section'+(n===1?'':'s')+' updated','内容也有调整':'Text also changed',
 '上版':'Previous','本版':'Current','看上版':'View previous','目录沿革':'Outline history','原位置':'Previous location','新位置':'New location',
 '看第 {n} 版':'View version {n}','回看目录调整':'Past outline changes','其他字段':'Other fields','读上一版':'Read previous',
 '{n} 次调整':n=>n+' change'+(n===1?'':'s'),'{n} 处':n=>n+' change'+(n===1?'':'s'),
 '小节内容单独对照。只换位置的计入保留。':'Text is compared separately. Sections that only moved count as unchanged.',
 '首次整理的小节均为新增。':'All sections in the first version are new.','、':', ','原会话位置 · {n} 处':'Session references · {n}'
}
let readerLanguage='zh'
function uiText(key){
 if(readerLanguage!=='en'||!key)return key
 if(Object.hasOwn(readerEnglish,key))return readerEnglish[key]
 const id=key.match(/\d+/)
 if(id){
  const template=readerEnglish[key.replace(/\d+/,'{n}')]
  if(template)return typeof template==='function'?template(+id[0]):template.replace('{n}',id[0])
 }
 if(key.includes(' · '))return key.split(' · ').map(uiText).join(' · ')
 if(key.includes(' → '))return key.split(' → ').map(uiText).join(' → ')
 if(key.startsWith('已填入上版的'))return 'Restored '+key.slice('已填入上版的'.length,-'。保存后生效。'.length).split('、').map(uiText).join(', ')+'. Save to apply.'
 return key
}
function ui(key){
 return '<span data-ui="'+esc(key)+'">'+esc(uiText(key))+'</span>'
}
function uiAttr(attr,key){
 return 'data-ui-'+attr+'="'+esc(key)+'" '+attr+'="'+esc(uiText(key))+'"'
}
function setUI(element,key,attr=''){
 if(attr){
  element.setAttribute('data-ui-'+attr,key)
  element.setAttribute(attr,uiText(key))
 }else{
  element.dataset.ui=key
  element.textContent=uiText(key)
 }
}
// Register the static controls before any session content is inserted.
const readerAttributes=['title','aria-label','placeholder']
for(const attr of readerAttributes){
 for(const el of document.querySelectorAll('['+attr+']'))setUI(el,el.getAttribute(attr),attr)
}
window.addEventListener('message',event=>{
 const locale=event.data?.locale
 if(event.source!==parent||event.data?.type!=='notebook-locale'||!['zh','en'].includes(locale)||locale===readerLanguage)return
 const anchor=space.scrollTop>0?rememberScroll():null
 readerLanguage=locale
 document.documentElement.lang=locale==='en'?'en':'zh-CN'
 for(const el of document.querySelectorAll('[data-ui]'))el.textContent=uiText(el.dataset.ui)
 for(const attr of readerAttributes){
  for(const el of document.querySelectorAll('[data-ui-'+attr+']'))el.setAttribute(attr,uiText(el.getAttribute('data-ui-'+attr)))
 }
 if(!D)return
 showOptions(false)
 for(const option of reviewBox.querySelectorAll('select option')){
  const {kind,item}=queue[+option.value]
  option.textContent=uiText(kind)+' · '+labelOnly(item.title)
 }
 $('#info').title=[uiText('整理详情'),$('#info span').textContent].filter(Boolean).join(' · ')
 if(view==='map'&&!synthesis.available()){
  const {scrollTop,scrollLeft}=space
  const active=document.activeElement?.closest('.node')?.id
  diagram()
  space.scrollTo(scrollLeft,scrollTop)
  if(active)document.getElementById(active)?.focus({preventScroll:true})
 }
 restoreScroll(anchor)
})
