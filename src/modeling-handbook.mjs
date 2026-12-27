import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { modelingRelations } from './model.mjs';

const catalog = [
  ['purpose','秘书替谁整理什么，认知体系、Kit 与导图各起什么作用',[]],
  ['core','什么值得留，怎样区分事实和推断、保留依据与修正',[]],
  ['organization','如何沿工作、学习或讨论主线找到对象和联系',[]],
  ['task-boundaries','区分独立分支、同一疑问的展开与原任务的回访',['skeleton','locate']],
  ['evidence','区分想法与认可、要求与执行，核实事实和关系',['fill','update']],
  ['revisions','区分进展、纠正和实际转变，修订已有认识',['review','update']],
];
const stageNames={skeleton:'搭骨架',fill:'填充',review:'复核',locate:'增量定位',update:'增量修改'};
const pages=catalog.map(([topic,description,stages])=>{
  const path=`docs/modeling/${topic}.md`;
  const text=readFileSync(new URL(`../${path}`,import.meta.url),'utf8').trim();
  if(!text)throw Error(`Empty modeling handbook page: ${path}`);
  return {topic,description,stages,path,text};
});
const startup=pages.filter(p=>!p.stages.length);
export const startupPaths=Object.freeze(startup.map(p=>p.path));
export const ruleTopics=Object.freeze(pages.filter(p=>p.stages.length).map(p=>p.topic));
const directory=pages.map(p=>`${p.path}：${p.description}。${p.stages.length?
  `${p.stages.map(s=>stageNames[s]).join('、')}随工序提供；可随时 full_read_rule("${p.topic}") 回查。`:'首次必读，正文如下。'}`).join('\n');
export const handbookOpening=`秘书阅读目录（以下是建模方法，不是会话证据）\n${directory}\n\n${startup.map(p=>`${p.path}\n${p.text}`).join('\n\n')}`;
export const relationGuide = Object.entries(modelingRelations).map(([id,r])=>`${id}: ${r.direction}`).join('；');
export const handbookHash = createHash('sha256').update(JSON.stringify([pages,handbookOpening,relationGuide])).digest('hex');
export function readRule(topic) {
  if(!ruleTopics.includes(topic))throw Error('Unknown modeling rule topic');
  const {path,text}=pages.find(p=>p.topic===topic);
  return {topic,path,text};
}
export const stageRules=stage=>pages.filter(p=>p.stages.includes(stage)).map(p=>readRule(p.topic));
