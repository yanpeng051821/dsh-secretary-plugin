// Optional Kafka/OMB scenario profile: config-readback wording and structured
// launch/echo log parsing used by OpenMessaging Benchmark style logs.
import {genericProfile, registerScenarioProfile} from './scenario-extractors.mjs';
import {digest} from './sources.mjs';
const uniq=a=>[...new Set(a)];
const instant=t=>Number.isFinite(t)&&Math.abs(t)<=8640000000000000?new Date(t).toISOString():null;
const sensitive=/pass|token|secret|auth|credential|key|cookie|bearer|[<>@]|:\/\//i;

// Extract complete adjacent structured launch and echo blocks, never a loose
// number from a prompt. The two clocks must not be combined into a date.
function block(lines,start){
  const head=lines[start]?.match(/^(\d\d:\d\d:\d\d(?:[.,]\d+)?)\s+.{0,100}?\bINFO\b\s+(?:-\s+)?([^{}]{1,180})\s*:\s*(\{.*)$/);
  if(!head)return;
  let json=head[3];
  for(let i=start;i<lines.length&&i<start+80&&json.length<=16000;i++){
    if(i>start)json+='\n'+lines[i];
    if(json.trimEnd().endsWith('}'))try{return {start:/^start(?:ing|ed)?\b/i.test(head[2]),value:JSON.parse(json),end:i,clock:head[1]};}catch{}
  }
}
function runtimeGroups(messages){
  const rows=[];
  for(const {seq,time,text} of messages){
    const lines=text.split(/\r?\n/);
    for(let i=0;i<lines.length;i++){
      const a=block(lines,i);if(!a?.start)continue;
      const b=block(lines,a.end+1);if(!b||b.start)continue;
      const paths=uniq(Object.values(a.value).flat().filter(p=>typeof p==='string'&&/^\/[^\s]+\/[\w.-]+\.[a-z0-9]{1,10}$/i.test(p)&&!sensitive.test(p)));
      for(const [key,obj] of Object.entries(b.value)){
        const files=paths.filter(p=>p.split('/').at(-1).replace(/\.[^.]+$/,'')===key);
        if(files.length!==1||!obj||typeof obj!=='object'||Array.isArray(obj))continue;
        const values=Object.entries(obj).filter(([k,v])=>/^[a-z][\w.-]{0,64}$/i.test(k)&&!sensitive.test(k)&&
          k!=='constructor'&&k!=='prototype'&&Number.isFinite(v));
        rows.push({seq,recordedAt:instant(time),clock:a.clock,line:i+1,through:b.end+1,path:files[0],values:Object.fromEntries(values)});
      }
      i=b.end;
    }
  }
  const groups=[];
  for(const [path,items] of Map.groupBy(rows,r=>r.path)){
    const keys=Object.keys(items[0].values).filter(k=>items.every(x=>Object.hasOwn(x.values,k))&&new Set(items.map(r=>r.values[k])).size>1);
    if(!keys.length)continue;
    groups.push({key:digest(path).slice(0,12),file:path.split('/').at(-1),events:items.map(({path,values,...rest})=>({...rest,
      values:Object.fromEntries(keys.map(k=>[k,values[k]]))}))});
  }
  return groups;
}


export const kafkaProfile = registerScenarioProfile({
  id: 'kafka-omb',
  receiptHint(text) {
    if (/\b(?:segment\.bytes|retention\.ms)\s*[:=]/iu.test(text)) return 'config-readback';
    return genericProfile.receiptHint(text);
  },
  runtimeGroups,
  conditionHints: genericProfile.conditionHints,
});
export default kafkaProfile;
