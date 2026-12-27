// Each studio runs in its own iframe. Only controls register labels here.
// Node names, Markdown, search terms, tags and stored palette IDs stay untouched.
const english = {
  '文件生成失败':'Could not create the file.',
  '请先完成编辑器中的操作，再保存。':'Finish editing before saving.',
  导图工具:'Mind map tools', 思维导图:'Mind map', 编辑标题:'Edit title', 备注:'Note',
  撤销:'Undo', 重做:'Redo', 查找:'Find', 上一个:'Previous', 下一个:'Next',
  关闭查找:'Close search', 关闭:'Close', 取消:'Cancel', 应用:'Apply', 知道了:'Got it',
  放大:'Zoom in', 缩小:'Zoom out', 层级:'Levels', 样式:'Style', 快捷键:'Shortcuts',
  子主题:'Child', 同级:'Sibling', 同级主题:'Sibling', 新主题:'New topic', 新分支:'New branch',
  默认:'Default', 松石:'Teal', 靛青:'Indigo', 紫藤:'Wisteria', 陶土:'Clay', 墨灰:'Slate', 海蓝:'Ocean',
  '文件结构不完整，请检查格式。':'Check the file format. Some required data is missing.',
  '导图超过 1800 个节点或 52 层，请拆分后导入。':'Split the map into fewer than 52 levels and at most 1,800 nodes.',
  '仅支持含 content.json 的新版 XMind 文件。':'Use a recent XMind file containing content.json.',
  '解压后的内容超过 6 MB。':'The extracted content exceeds 6 MB.',
  未命名:'Untitled', 概要:'Summary', 'DSH 秘书':'DSH Secretary', 关联:'Link', 外框:'Boundary',
  '双击修改标题 · 拖动节点调整层级':'Double-click to rename · Drag to move',
  '这份草稿无法打开，当前显示原稿。':'Could not open this draft. Showing the original.',
  查看或编辑节点内容:'View or edit node details',
  '这次操作没有完成，请检查内容后重试。':'Could not complete the action. Check the content and try again.',
  '请先选中要查看的节点。':'Select a node to view its details.',
  '请先在画布上选中一个节点。':'Select a node on the canvas first.',
  节点内容:'Node details', 放大编辑区:'Expand editor', 还原编辑区:'Restore editor size',
  标题:'Title', 节点标题:'Node title', '添加备注…':'Add a note…', '标签，用逗号分隔':'Tags, separated by commas',
  添加标签:'Add tags', 多个标签用逗号分隔:'Separate tags with commas',
  配色:'Palette', 结构:'Layout', 文字:'Text', 加粗:'Bold', 斜体:'Italic', 下划线:'Underline', 划掉:'Strikethrough',
  文字颜色:'Text color', 节点底色:'Node fill', 绿:'Green', 蓝:'Blue', 紫:'Purple', 红:'Red', 黄:'Yellow', 白:'White', 灰:'Gray',
  形状:'Shape', 矩形:'Rectangle', 圆角:'Rounded', 椭圆:'Ellipse', 菱形:'Diamond', 八边形:'Octagon',
  格式刷:'Format painter', '点击目标节点应用样式，按 Esc 结束。':'Click a node to apply the style. Press Esc to finish.',
  清除自定义样式:'Clear custom styles', 清空标记:'Clear markers', 关联线:'Connect nodes',
  '点击要关联的节点，按 Esc 取消。':'Click a node to connect it. Press Esc to cancel.',
  添加概要:'Add summary', 添加外框:'Add boundary',
  '按住 Ctrl 或 ⌘ 点选多个节点，双击连线或外框添加文字。':'Ctrl-click or ⌘-click to select multiple nodes. Double-click a line or boundary to add text.',
  添加父节点:'Add parent', 上移:'Move up', 下移:'Move down', 提升一层:'Promote', 展开或收起分支:'Toggle branch',
  画布内编辑:'On this canvas', 复制分支:'Copy branch', 剪切分支:'Cut branch', 粘贴为子节点:'Paste as child',
  只删除此节点:'Delete node only', 删除分支:'Delete branch', 删除键:'Delete', 会话导图:'Session map',
  '导出失败。导图较大时可尝试 SVG 或分支折叠后重试。':'Export failed. For large maps, try SVG or collapse some branches.',
  '文件超过 6 MB，请拆分后导入。':'Split the file into parts smaller than 6 MB before importing.',
  '用本地文件替换草稿？':'Replace the draft with a local file?',
  '只读取文字、允许的样式和节点关系。XMind 仅导入第一张画布。':'Only text, supported styles and relationships are imported. For XMind, only the first sheet is used.',
  导入:'Import', '导入失败。请使用 6 MB 以内的新版 XMind、SMM、Markdown 或缩进文本。':'Import failed. Choose a recent XMind, SMM, Markdown or indented text file up to 6 MB.',
  导入本地文件:'Import file', 'XMind / SMM / 文本':'XMind / SMM / text', 导出整份草稿:'Export full draft',
  可编辑源文件:'Editable source', 带备注的大纲:'Outline with notes', 缩进标题:'Indented outline',
  导出当前展开的画面:'Export visible branches', 矢量图:'Vector image', 图片:'Image', 文档:'Document',
  草稿管理:'Draft', 恢复秘书原稿:'Restore original', '恢复秘书原稿？':'Restore the original map?',
  '将清除这份编辑草稿。如需保留修改，请先导出可编辑源文件。':'Restoring clears this draft. Export the editable source first to keep your changes.',
  恢复原稿:'Restore original', 编辑与快捷键:'Editing shortcuts', '新增下级、同级、上级':'Add child, sibling or parent',
  'Tab、Enter、Shift Tab':'Tab, Enter, Shift Tab', 修改标题:'Rename', '双击或 F2':'Double-click or F2', 折叠选中分支:'Collapse selected branch',
  '剪切、复制、粘贴':'Cut, copy, paste', 'Ctrl X、C、V':'Ctrl X, C, V', '撤销、重做':'Undo, redo', 'Ctrl Z、Y':'Ctrl Z, Y',
  查找标题:'Find a title', '平移、缩放':'Pan, zoom', '拖动画布、Ctrl 滚轮':'Drag canvas, Ctrl + scroll',
  移动分支:'Move a branch', 拖动节点到新位置:'Drag the node', 选择多个节点:'Select multiple nodes',
  '按住 Ctrl 点选，或右键框选':'Ctrl-click or right-drag', 编辑备注:'Edit note', 点击节点旁的文稿图标:'Click the note icon',
  保存当前画布:'Save canvas', 结束关联或格式刷:'End linking or painting',
  'Mac 可用 ⌘ 代替 Ctrl。复制粘贴节点仅限当前画布，导图编辑不会改变会话笔记。':'On Mac, use ⌘ instead of Ctrl. Copy and paste nodes within this canvas. Editing the map leaves your session notes unchanged.',
  节点:'Node', 关系:'Links', 标记:'Markers', 布局与主题:'Layout & theme', 搜索标题:'Find titles', 文件:'File', 更多工具:'More tools',
  '还原为 100%':'Reset to 100%', 适应画布:'Fit to canvas', 收起:'Collapse', 展开:'Expand', 回到中心主题:'Center root',
  重新排列:'Rearrange', 小地图:'Minimap', 查找节点标题:'Find node titles',
  优先级图标:'Priority', 进度图标:'Progress', 表情图标:'Emoji', 标记图标:'Symbols',
  逻辑结构图:'Right tree', 向左逻辑结构图:'Left tree', 组织结构图:'Org chart', 目录组织图:'Outline',
  时间轴:'Timeline', 时间轴2:'Alternating', 竖向时间轴:'Vertical', 竖向时间轴2:'Vertical left', 竖向时间轴3:'Vertical right',
  鱼骨图:'Fishbone', 鱼骨图2:'Fish outline',

  '文稿过长，请减少到 200 万字以内。':'Shorten the document to 2 million characters or fewer.',
  '缺少标题。':'Add a heading.',
  '标题太长，请将说明放在下一行。':'Heading too long. Move details to the next line.',
  '有重复的一级标题。请用 ## 开始新分支。':'Only one top-level heading is allowed. Start a new branch with ##.',
  '跳过了上一级标题。':'Do not skip a heading level.',
  '之前有正文，请先添加 # 总标题。':'Add a # heading before the body text.',
  '请用 # 和空格写下总标题。':'Start the main heading with # and a space.',
  '标题过多，请减少到 3000 个以内。':'Use at most 3,000 headings.',
  '目录不完整，请检查标题层级。':'Incomplete outline. Check the heading levels.',
  编辑源文:'Edit source', 展开层级:'Expand levels', 导出:'Export', 更多:'More', 'Markmap 导图':'Markmap mind map',
  查找标题或正文:'Find in titles or text', 上一处:'Previous match', 下一处:'Next match', 当前位置:'Current location',
  实际大小:'Actual size', 适合窗口:'Fit to window', 含正文:'Full text', 仅标题:'Headings only', 返回目录:'Back to outline',
  目录:'Outline', 编辑本节:'Edit section', 关闭侧栏:'Close sidebar', 'Markdown 源文':'Markdown source',
  '恢复秘书整理的原稿？':'Restore the original map?', '当前编辑稿和样式设置将被清除。':'This clears the current draft and style settings.',
  只看主线:'Top level only', 展开两层:'Expand 2 levels', 展开三层:'Expand 3 levels', 展开四层:'Expand 4 levels', 展开五层:'Expand 5 levels',
  阅读正文:'Read section', 回到总标题:'Go to root', 'Markdown 目录':'Markdown outline', 'Markdown 全文':'Markdown', 笔记:'Note',
  添加子主题:'Add child', 添加同级主题:'Add sibling', 上一节:'Previous section', 下一节:'Next section',
  展开全部:'Expand all', 折叠或展开当前分支:'Toggle current branch', 纸面:'Background', 明亮:'Light', 暖白:'Warm', 深色:'Dark',
  分支配色:'Branch colors', 自然:'Natural', 单色:'Monochrome', 间距:'Spacing', 紧凑:'Compact', 标准:'Standard', 宽松:'Relaxed',
  'Markdown 文稿':'Markdown document', 'SVG · 当前展开范围':'SVG · Visible branches', '离线网页 · 导图与全文':'HTML · Map and full text',
  居中当前主题:'Center current topic', 在文稿中定位:'Locate in source', '⌘ / Ctrl + F　查找':'⌘ / Ctrl + F　Find',
  '↑ ↓　逐节阅读':'↑ ↓　Browse sections', '← →　收起与展开':'← →　Collapse or expand',
  'Tab　调整标题层级':'Tab　Shift heading level', '恢复原稿…':'Restore original…', 会话笔记:'Session notes',
};

export let locale='zh';
export const t=key=>locale==='en' && Object.hasOwn(english,key) ? english[key] : key;

// Keep references weak so dismissed menus and outline rows can be collected.
// Repaint only registered UI strings, never the editor, selection or undo stack.
const labels=new WeakMap();
function repaint(el){
  for(const [attr,key] of Object.entries(labels.get(el)??{})){
    const value=typeof key==='function'?key():t(key);
    if(attr==='text') {
      if(el.firstChild?.nodeType===Node.TEXT_NODE) el.firstChild.data=value;
      else el.prepend(document.createTextNode(value));
    } else el.setAttribute(attr,value);
  }
}
export function label(el,fields){
  el.dataset.studioUi='';
  labels.set(el,{...labels.get(el),...fields});
  repaint(el);
}
export function setStudioLocale(next){
  if((next!=='zh'&&next!=='en')||next===locale)return;
  locale=next;
  document.documentElement.lang=locale==='en'?'en':'zh-CN';
  document.querySelectorAll('[data-studio-ui]').forEach(repaint);
  document.dispatchEvent(new Event('studio-locale'));
}
