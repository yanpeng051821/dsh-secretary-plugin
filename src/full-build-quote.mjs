// A model may lose spaces in Chinese prose. Recover one literal source span
// within one cited part, never a synthetic join or a new evidence address.
export function recoverQuote(item,words){
 const q=item.quote;
 if(typeof q!=='string'||q.length>200||item.refs.length!==1)return null;
 const parts=words.get(item.refs[0]);
 if(!parts||parts.some(p=>p.includes(q)))return null;
 const compact=s=>s.replace(/[ \t\u3000]+/gu,'');
 const key=compact(q);
 if(key.length<6||!/[\p{Script=Han}]/u.test(key)||/[\r\n`{}<>\\]/u.test(q))return null;
 // No changes inside numbers, identifiers, paths, operators or units.
 const signature=s=>s.replace(/^[ \t\u3000]+|[ \t\u3000]+$|(?<=\p{Script=Han})[ \t\u3000]+|[ \t\u3000]+(?=\p{Script=Han})/gu,'');
 let match=null;
 for(const text of parts){
  const body=compact(text);
  const start=body.indexOf(key);
  if(start<0)continue;
  if(match!==null||body.indexOf(key,start+1)>=0)return null;
  let i=0,j=0;
  while(j<start)if(!/[ \t\u3000]/u.test(text[i++]))j++;
  while(/[ \t\u3000]/u.test(text[i]))i++;
  const from=i;
  while(j<start+key.length)if(!/[ \t\u3000]/u.test(text[i++]))j++;
  match=text.slice(from,i);
  if(match.length>200||signature(match)!==signature(q))return null;
 }
 return match;
}
