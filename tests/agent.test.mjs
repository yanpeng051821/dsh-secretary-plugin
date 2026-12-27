import test from 'node:test';
import assert from 'node:assert/strict';
import { createGenerator } from '../src/agent.mjs';
import { taskMemberships } from '../src/task-scope.mjs';
import { DomainError } from '../src/store.mjs';

function fixture(run, validateDraft, args = {}) {
  const handlers = new Map(), tools = new Map(), reports = [], steered = [];
  let prompt;
  const session = { id: '' };
  const emit = (name, data) => handlers.get('session/event')?.(session, { type: name, data });
  const agent = { session, followup(message) { this.input = JSON.parse(message.content[0].text); }, cancel() {}, steer: message => steered.push(message),
    whenIdle: () => run({ tools, handlers, emit, agent, steered, prompt }) };
  const ctx = { agents: { async create(options) {
    session.id = options.sessionId;
    options.setup({
      tools: { restrict() {}, register: tool => tools.set(tool.name, tool) },
      systemPrompt: { section(section) { prompt = section.text; } }, on: (name, fn) => handlers.set(name, fn),
    });
    return { agent, dispose() {} };
  } } };
  return { reports, steered, generate: () => createGenerator(ctx, '/tmp', message => message)({
    context: {}, settings: {}, batch: { from: 0, to: 12 }, signal: new AbortController().signal,
    report: info => reports.push(info),
    readEvidence: seq => ({ seq, time: 123, role: 'evidence', text: 'e'.repeat(15000) }),
    validateDraft,
    ...args,
  }) };
}

test('the model is told which explicit relation enables task-scope reads', async () => {
  const run = { id: 'run', type: 'run' }, task = { id: 'task', type: 'task' };
  const { generate } = fixture(async ({ tools, prompt }) => {
    const ownership = prompt.match(/(\w+)（成员对象 → 所属 task/u)?.[1];
    const state = { objects: { run, task }, relations: { link: { kind: ownership, from: run.id, to: task.id } } };
    assert.ok(taskMemberships(state).get(run.id).has(task.id));
    assert.match(prompt, /uses_config（run → .* configuration/u);
    assert.match(prompt, /observes（observation → .* run/u);
    await tools.get('cognitive_submit').execute({ changes: { summary: 'Done', operations: [] } }, { concludeTurn() {} });
  });
  await generate();
});

test('a model that hits max-tokens without submitting is reported as output exhaustion', async () => {
  const { generate } = fixture(async ({ emit }) => emit('turn/end', { reason: { kind: 'max-tokens' } }));
  await assert.rejects(generate(), { code: 'model-output-limit' });
});

test('failure to create an agent never reports a dispatched task',async()=>{
  const rows=[],generate=createGenerator({agents:{create:async()=>{throw Error('cannot create');}}},'.',m=>m);
  await assert.rejects(()=>generate({settings:{},batch:{},context:{},signal:new AbortController().signal,trace:(stage,outcome)=>rows.push([stage,outcome])}),/cannot create/);
  assert.ok(rows.some(r=>r[0]==='agent-create'));assert.ok(rows.every(r=>r[0]!=='dispatch'));
});

test('a normal text-only stop gets one explicit opportunity to submit without dropping the batch', async () => {
  const { generate, steered } = fixture(async ({ handlers, tools, agent, steered }) => {
    const stopping = handlers.get('agent/turn-stopping');
    await stopping?.({ agent }); await stopping?.({ agent });
    if (steered.length) await tools.get('cognitive_submit').execute({ changes: { summary: 'Reviewed, no durable change', operations: [] } }, { concludeTurn() {} });
  });
  assert.deepEqual(await generate(), { summary: 'Reviewed, no durable change', operations: [] });
  assert.equal(steered.length, 1);
});

test('whole-draft rejection returns immediate bounded actionable feedback without raw values', async () => {
  const { generate } = fixture(async ({ tools }) => {
    await assert.rejects(tools.get('cognitive_submit').execute({ changes: { summary: 'bad', operations: [{}] } }, {}),
      error => error.details.rule === 'verification-evidence' && error.message.includes('"operation":1') &&
        error.message.includes('本批') && !error.message.includes('private-value'));
  }, () => { throw new DomainError('invalid-output', 'private-value', { rule: 'verification-evidence', operation: 1 }); });
  await assert.rejects(generate(), { code: 'draft-rejected' });
});
test('tool staging rejects misplaced measured facts, preserves a neutral attribution and does not log field text', async () => {
  const trace=[];
  const { generate }=fixture(async ({tools})=>{
    const submit=tools.get('cognitive_submit').execute, execution={concludeTurn(){}};
    const changes={summary:'记录容量',operations:[{type:'object.create',object:{id:'historical',type:'issue',title:'旧轮故障',
      fields:{summary:'本轮数据盘容量64GB。'},evidence:[{sourceId:'s',seq:2}]}}]};
    await assert.rejects(submit({changes},execution),{details:{rule:'measurement-owner',operation:1}});
    changes.operations[0].object.title='当次容量读数（实例未辨明）';
    await submit({changes},execution);
  },undefined,{batch:{from:0,to:4,skeleton:{users:[{seq:2,text:'本轮数据盘容量64GB。'}]}},
    trace:(stage,outcome,meta)=>trace.push({stage,outcome,...meta})});
  assert.equal((await generate()).operations[0].object.title,'当次容量读数（实例未辨明）');
  assert.ok(trace.some(t=>t.code==='measurement-owner'));
  assert.doesNotMatch(JSON.stringify(trace),/64GB|旧轮故障/);
});

test('a staged tool response returned after the host deadline cannot become a successful commit', async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {generate}=fixture(async ({tools})=>{
    await tools.get('cognitive_submit').execute({changes:{summary:'Examined',operations:[]}},{concludeTurn(){}});
    t.mock.timers.tick(180000);
  });
  await assert.rejects(generate(),{code:'model-timeout'});
});
test('repair replaces the rejected operation only, rejects a fictitious probe, and revalidates the whole draft', async()=>{
  let calls=0, ended=0;
  const first={type:'object.create',object:{id:'one',title:'真实指标',evidence:[{sourceId:'s',seq:2}]}};
  const final={type:'object.create',object:{id:'two',title:'记录配置',evidence:[{sourceId:'s',seq:2}]}};
  const {generate}=fixture(async({tools})=>{
    const exec={concludeTurn(){ended++;}}, submit=tools.get('cognitive_submit'),repair=tools.get('cognitive_repair');
    await assert.rejects(submit.execute({changes:{summary:'更新',operations:[first,{...final,object:{...final.object,title:'测试探针'}}]}},exec),
      {details:{rule:'ungrounded-placeholder',operation:2}});
    await assert.rejects(repair.execute({index:1,operation:final},exec));
    assert.equal(ended,0);
    await repair.execute({index:2,operation:final},exec);
  },()=>{calls++;},{batch:{from:0,to:2,skeleton:{users:[{seq:2,text:'读取配置和指标'}]}}});
  assert.deepEqual((await generate()).operations,[first,final]);assert.equal(ended,1);assert.equal(calls,2);
});

test('model evidence reads are bounded across the batch and leave a submission path open', async () => {
  const { generate, reports } = fixture(async ({ tools }) => {
    const evidence = tools.get('cognitive_evidence');
    for (let seq = 0; seq < 6; seq++) assert.ok(JSON.parse((await evidence.execute({ seq })).text).text.length <= 2400);
    await assert.rejects(evidence.execute({ seq: 6 }), /预算/);
    await tools.get('cognitive_submit').execute({ changes: { summary: 'Done', operations: [] } }, { concludeTurn() {} });
  });
  await generate();
  assert.equal(reports.at(-1).evidenceReads, 6);
});

test('a rejected draft cannot become a successful no-op', async () => {
  let concluded = false;
  const { generate, reports, steered } = fixture(async ({ tools, handlers }) => {
    const submit = tools.get('cognitive_submit').execute;
    const execution = { concludeTurn() { concluded = true; } };
    await assert.rejects(submit({ changes: { summary: 'Bad draft', operations: [{}] } }, execution), /type/);
    handlers.get('agent/turn-stopping')();
    await assert.rejects(submit({ changes: { summary: 'Skip', operations: [] } }, execution), /空/);
  }, draft => { if (draft.operations.some(op => !op.type)) throw new Error('Missing type'); });
  await assert.rejects(generate(), { code: 'draft-rejected' });
  assert.equal(concluded, false);
  assert.equal(reports.at(-1).rejectedSubmissions, 2);
  assert.doesNotMatch(steered[0].content[0].text, /operations:\[\]/);
});

test('a candidate cannot be cited until its content is read, including text fallback', async () => {
  for (const submission of ['text', 'tool', 'operations']) {
    const batch = { from: 0, to: 4, skeleton: { users: [{ seq: 1, text: 'requirement' }], assistant: [{ seq: 4, userSeq: 1 }] } };
    const { generate } = fixture(async ({ tools, emit, handlers }) => {
      const object = { id: 'reply', type: 'event', title: 'Result' };
      const value = { summary: 'Change', operations: [{ type: 'object.create', object: { ...object, evidence: [{ sourceId: 's', seq: 4 }] } }] };
      const execution = { concludeTurn() {} };
      const submit = () => submission === 'text' ? (finalAnswer(emit, envelope(JSON.stringify(value))), handlers.get('agent/turn-stopping')())
        : submission === 'tool' ? tools.get('cognitive_submit').execute({ changes: value }, execution)
        : tools.get('cognitive_object_create').execute({ object, evidenceRefs: ['E4'] });
      if (submission === 'text') await submit(); else await assert.rejects(submit(), { details: { rule: 'evidence-unissued', operation: 1 } });
      const read = args => tools.get('cognitive_evidence').execute(args).then(r => JSON.parse(r.text));
      const first = await read({ seq: 4 }), second = await read({ seq: 4, offset: first.nextOffset });
      assert.equal(second.offset, 2400); assert.equal(second.text[0], 'B');
      await submit();
      if (submission === 'operations') await tools.get('cognitive_finish').execute({ summary: 'Change' }, execution);
      emit('turn/end', { reason: { kind: 'completed' } });
    }, undefined, { batch, submission, context: { source: { id: 's' } }, readEvidence: () => ({ seq: 4, text: 'A'.repeat(2400) + 'B' }) });
    assert.equal((await generate()).operations.length, 1);
  }
});

test('a corrected non-empty draft can still be staged after Kit rejection', async () => {
  const corrected = { summary: 'Corrected', operations: [{ type: 'object.update', id: 'task', patch: { title: 'Updated' } }] };
  const { generate, reports } = fixture(async ({ tools }) => {
    const submit = tools.get('cognitive_submit').execute, execution = { concludeTurn() {} };
    await assert.rejects(submit({ changes: { ...corrected, summary: 'Rejected' } }, execution), /missing evidence/);
    await submit({ changes: JSON.stringify(corrected) }, execution);
  }, draft => { if (draft.summary === 'Rejected') throw new Error('missing evidence'); });
  assert.deepEqual(await generate(), corrected);
  assert.equal(reports.at(-1).rejectedSubmissions, 1);
});

test('DSH malformed tool JSON is distinct from other provider errors and Kit rejections', async () => {
  for (const [message, code, expected] of [
    ['DeepSeek Messages stream: tool input is invalid JSON', 'MALFORMED_RESPONSE', 'model-tool-json'],
    ['Tool call "cognitive_submit": Expected \',\' or \']\' after array element in JSON at position 1761 (line 1 column 1762)', 'MALFORMED_RESPONSE', 'model-tool-json'],
    ['Tool call "cognitive_object_create": Unexpected non-whitespace character after JSON at position 284 (line 1 column 285)', 'MALFORMED_RESPONSE', 'model-tool-json'],
    ['Tool call "cognitive_object_create": Unterminated string in JSON at position 100 (line 1 column 101)', 'MALFORMED_RESPONSE', 'model-tool-json'],
    ['DeepSeek Messages stream: SSE contains invalid JSON', 'MALFORMED_RESPONSE', 'model-request'],
    ['Tool call "parse": malformed model response', 'MALFORMED_RESPONSE', 'model-request'],
    ['request unavailable', 'AUTH', 'model-request'],
    ['context window exhausted', 'CONTEXT_WINDOW_EXCEEDED', 'model-context-limit'],
  ]) {
    const { generate } = fixture(async ({ handlers, emit }) => {
      handlers.get('agent/error')({ error: Object.assign(new Error(message), { code }) });
      emit('turn/end', { reason: { kind: 'error' } });
    });
    await assert.rejects(generate(), { code: expected });
  }
});

const envelope = payload => `BEGIN_COGNITIVE_CHANGESET\n${payload}\nEND_COGNITIVE_CHANGESET`;
const finalAnswer = (emit, text, { finish = 'stop', interrupted, extra } = {}) => {
  emit('step/start', {});
  emit('assistant/message', { interrupted, message: { content: [
    { type: 'reasoning', text: 'Not part of the final answer' },
    { type: 'text', text: text.slice(0, 20) }, { type: 'text', text: text.slice(20) },
    ...(extra ? [extra] : []),
  ] }, stream: [{ type: 'chunk', chunk: { type: 'finish', reason: { kind: finish } } }] });
};

test('text submission preserves read tools and validates exactly one final change set', async () => {
  const draft = { summary: 'Corrected', operations: [{ type: 'object.update', id: 'task', patch: { title: 'Updated' } }] };
  let checked = 0;
  const { generate, reports, steered } = fixture(async ({ tools, emit, handlers, prompt }) => {
    assert.deepEqual([...tools.keys()], ['cognitive_read', 'cognitive_evidence']);
    assert.match(prompt, /BEGIN_COGNITIVE_CHANGESET/u);
    assert.doesNotMatch(prompt, /cognitive_submit/u);
    await tools.get('cognitive_evidence').execute({ seq: 2 });
    finalAnswer(emit, envelope(JSON.stringify(draft)));
    handlers.get('agent/turn-stopping')();
    emit('turn/end', { reason: { kind: 'completed' } });
  }, value => { checked++; assert.deepEqual(value, draft); }, { submission: 'text' });
  assert.deepEqual(await generate(), draft);
  assert.equal(checked, 1);
  assert.equal(reports.at(-1).submitAttempts, 1);
  assert.equal(steered.length, 0);
});

test('text submission refuses partial, mixed, interrupted and non-final messages', async () => {
  const text = envelope('{"summary":"Reviewed","operations":[]}');
  for (const [response, options, code] of [
    [text.replace('\nEND_COGNITIVE_CHANGESET', ''), {}, 'model-submit-json'],
    [envelope('{"summary":'), {}, 'model-submit-json'],
    [`Example:\n${text}`, {}, 'model-submit-json'],
    [`${text}\n${text}`, {}, 'model-submit-json'],
    [text, { interrupted: true }, 'model-no-submit'],
    [text, { finish: 'max-tokens' }, 'model-output-limit'],
    [text, { extra: { type: 'tool-call' } }, 'model-no-submit'],
  ]) {
    const { generate } = fixture(async ({ emit, handlers }) => {
      finalAnswer(emit, response, options);
      handlers.get('agent/turn-stopping')();
      emit('turn/end', { reason: { kind: 'completed' } });
    }, () => assert.fail('Not a complete final submission'), { submission: 'text' });
    await assert.rejects(generate(), { code });
  }
});

test('text submission cannot bypass Kit validation with an empty correction', async () => {
  const { generate, reports } = fixture(async ({ emit, handlers }) => {
    finalAnswer(emit, envelope('{"summary":"Rejected","operations":[{}]}'));
    handlers.get('agent/turn-stopping')();
    finalAnswer(emit, envelope('{"summary":"Skip","operations":[]}'));
    handlers.get('agent/turn-stopping')();
    emit('turn/end', { reason: { kind: 'completed' } });
  }, () => { throw Error('Operation is invalid'); }, { submission: 'text' });
  await assert.rejects(generate(), { code: 'draft-rejected' });
  assert.equal(reports.at(-1).rejectedSubmissions, 2);
});

test('text submission gets the Kit validation reason and can correct the same draft', async () => {
  const corrected = { summary: 'Corrected', operations: [{ type: 'object.update', id: 'task', patch: { title: 'Updated' } }] };
  const { generate, reports } = fixture(async ({ emit, handlers, steered }) => {
    finalAnswer(emit, envelope('{"summary":"Rejected","operations":[{}]}'));
    handlers.get('agent/turn-stopping')();
    assert.match(steered[0].content[0].text, /"code":"invalid"/u);
    assert.doesNotMatch(steered[0].content[0].text, /not-a-real-secret/u);
    finalAnswer(emit, envelope(JSON.stringify(corrected)));
    handlers.get('agent/turn-stopping')();
    emit('turn/end', { reason: { kind: 'completed' } });
  }, value => {
    if (value.summary === 'Rejected') throw new DomainError('invalid', 'evidence must be an array; password=not-a-real-secret');
  }, { submission: 'text' });
  assert.deepEqual(await generate(), corrected);
  assert.equal(reports.at(-1).rejectedSubmissions, 1);
});

test('budget recovery preserves receipt hints while trimming the directory and tool responses', async () => {
  const receiptTargets = { items: [{ receiptSeq: 1, callSeq: 0 }], total: 1 };
  const { generate } = fixture(async ({ tools, agent }) => {
    assert.deepEqual(agent.input.context.receiptTargets, receiptTargets);
    assert.equal(agent.input.context.objects.items.length, 16);
    assert.equal(agent.input.context.objects.nextOffset, 16);
    const { text } = JSON.parse((await tools.get('cognitive_evidence').execute({ seq: 1 })).text);
    assert.equal(text.length, 1600);
    assert.ok((await tools.get('cognitive_read').execute({ kind: 'objects' })).text.length < 3300);
    await tools.get('cognitive_submit').execute({ changes: { summary: 'Done', operations: [] } }, { concludeTurn() {} });
  }, undefined, {
    recovery: 'model-context-limit',
    context: { receiptTargets, objects: { items: Array.from({ length: 30 }, (_, i) => ({ id: i })), total: 35, nextOffset: 30 } },
    readCognition: args => { assert.equal(args.limit, 3); return { data: 'x'.repeat(10000) }; },
  });
  await generate();
});

test('small operations use issued evidence, host-owned fields, and never return a partial draft', async () => {
  for (const finish of [false, true]) {
    const trace = [], validated = [];
    const { generate } = fixture(async ({ tools, agent, emit }) => {
      assert.equal(agent.input.batch.events[0].ref, 'E3');
      const submit = tools.get('cognitive_object_create').execute;
      const object = { id: 'task', type: 'task', title: 'Sensitive fixture title' };
      await assert.rejects(submit({ object, evidenceRefs: ['E2', 'E99', 'bad-ref'] }), { details: { rule: 'evidence-unissued', operation: 1 } });
      const earlier = JSON.parse((await tools.get('cognitive_evidence').execute({ seq: 2 })).text);
      assert.equal(earlier.ref, 'E2');
      await submit({ object, evidenceRefs: [earlier.ref, 'E3'] });
      await tools.get('cognitive_placement_put').execute({ placement: { id: 'p', objectId: 'task', sourceId: 'forged-source' } });
      if (finish) await tools.get('cognitive_finish').execute({ summary: 'Observed' }, { concludeTurn() {} });
      emit('turn/end', { reason: { kind: 'completed' } });
    }, draft => validated.push(draft), {
      context: { source: { id: 'host-source' } }, batch: { from: 3, to: 3, events: [{ seq: 3, text: 'fixture' }], evidenceIndex: [] },
      submission: 'operations', trace: (stage, outcome, detail) => trace.push({ stage, outcome, ...detail }),
    });
    if (finish) {
      const result = await generate();
      assert.deepEqual(result.operations[0].object.evidence, [{ sourceId: 'host-source', seq: 2 }, { sourceId: 'host-source', seq: 3 }]);
      assert.equal(result.operations[1].placement.sourceId, 'host-source');
      assert.equal(validated.length, 3);
    } else {
      await assert.rejects(generate(), { code: 'draft-rejected' });
      assert.equal(validated.length, 2);
    }
    assert.ok(trace.some(row => row.code === 'evidence-unissued' && row.operation === 1));
    assert.ok(trace.some(row => row.code === 'evidence-unissued' && row.operationTypes?.includes('object.create') && row.objectTypes?.includes('task')));
    assert.ok(trace.some(row => row.code === 'evidence-unissued' && row.references?.includes(2) && row.references?.includes(99) &&
      row.referenceScopes?.includes('prior-unread') && row.referenceScopes?.includes('future') && row.referenceScopes?.includes('malformed')));
    assert.ok(trace.some(row => row.stage === 'evidence-read' && row.outcome === 'passed' && row.seq === 2));
    assert.ok(trace.some(row => row.stage === 'stage' && row.outcome === 'passed' && row.operationTypes?.includes('placement.put')));
    assert.doesNotMatch(JSON.stringify(trace), /Sensitive fixture title|forged-source/);
  }
});

test('small-operation schemas enforce the Kit minimum shape before execution', async () => {
  const { generate } = fixture(async ({ tools, emit }) => {
    const create = tools.get('cognitive_object_create').parameters;
    assert.deepEqual(create.required, ['object', 'evidenceRefs']);
    assert.deepEqual(create.properties.object.required, ['id', 'type', 'title']);
    assert.equal(create.properties.evidenceRefs.minItems, 1);
    assert.equal(create.properties.object.properties.title.minLength, 1);
    assert.equal(create.properties.object.additionalProperties, false);
    const relation = tools.get('cognitive_relation_put').parameters;
    assert.deepEqual(relation.required, ['relation', 'evidenceRefs']);
    assert.deepEqual(relation.properties.relation.required, ['id', 'from', 'to', 'kind', 'basis']);
    assert.equal(relation.properties.evidenceRefs.minItems, 1);
    assert.equal(relation.properties.relation.properties.basis.minLength, 1);
    assert.equal(relation.properties.relation.additionalProperties, false);
    const placement = tools.get('cognitive_placement_put').parameters.properties.placement;
    assert.equal(placement.additionalProperties, false);
    assert.ok(!Object.hasOwn(placement.properties, 'sourceId'));
    await tools.get('cognitive_finish').execute({ summary: 'No durable value' }, { concludeTurn() {} });
    emit('turn/end', { reason: { kind: 'completed' } });
  }, () => {}, { submission: 'operations' });
  await generate();
});

test('text fallback distinguishes internally malformed JSON from a structurally invalid draft', async () => {
  for (const [text, expected] of [['{"summary":]}', 'decode-json'], ['{"summary":1,"operations":[]}', 'decode-shape']]) {
    const trace = [];
    const { generate } = fixture(async ({ emit, handlers }) => {
      finalAnswer(emit, envelope(text));
      handlers.get('agent/turn-stopping')();
      emit('turn/end', { reason: { kind: 'completed' } });
    }, () => assert.fail('Invalid decode must not reach draft validation'), {
      submission: 'text', trace: (stage, outcome, detail) => trace.push({ stage, outcome, ...detail }),
    });
    await assert.rejects(generate(), { code: 'model-submit-json' });
    assert.ok(trace.some(row => row.stage === 'decode' && row.code === expected && row.characters > 0));
  }
});

test('malformed text cannot be corrected by an empty change set that advances the checkpoint', async () => {
  const trace = [], steered = [];
  const { generate } = fixture(async ({ emit, handlers, agent }) => {
    agent.steer = message => { steered.push(message.content[0].text); };
    finalAnswer(emit, envelope('{"summary":]}'));
    handlers.get('agent/turn-stopping')();
    finalAnswer(emit, envelope('{"summary":"Reviewed","operations":[]}'));
    handlers.get('agent/turn-stopping')();
    emit('turn/end', { reason: { kind: 'completed' } });
  }, () => {}, { submission: 'text', trace: (stage, outcome, detail) => trace.push({ stage, outcome, ...detail }) });
  await assert.rejects(generate(), { code: 'draft-rejected' });
  assert.ok(trace.some(row => row.stage === 'decode' && row.code === 'decode-json'));
  assert.ok(trace.some(row => row.stage === 'stage' && row.code === 'empty-after-rejection'));
  assert.match(steered[0], /前次提交无效或被拒，请修正后提交非空改动/);
});
