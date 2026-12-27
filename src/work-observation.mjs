// Summarize the latest attempt, without treating a retry or a proposal as a commit.
export function observation(run,live){
  if(!run)return null;
  const attempt=run.attempts?.length??0;
  const trace=(run.trace??[]).filter(r=>r.attempt==null || r.attempt===attempt);
  const receipt=trace.findLast(r=>r.outcome==='passed'&&(r.stage==='commit'||r.stage==='review'&&r.code==='accepted'));
  const staged=trace.findLast(r=>r.stage==='stage'&&r.outcome==='passed');
  const keyEvents=new Set(['dispatch','evidence-read','cognition-read','stage','draft-check','commit','review']);
  const landmarks=new Map();
  for(const row of trace)if(keyEvents.has(row.stage)&&row.outcome!=='started')landmarks.set(row.stage,row);
  const visible=new Set([...landmarks.values(),...trace.slice(-2)]);
  const events=trace.filter(row=>visible.has(row));
  return {attempt,events,last:trace.at(-1)??null,revision:receipt?.revision??null,
    operations:staged?.operations??null,
    shape:run.draftShape?.attempt===attempt?run.draftShape:null,
    draft:run.outcome==='running'&&live?.batchId===run.batchId&&live?.attempt===attempt?live.preview:null};
}
