import test from 'node:test';
import assert from 'node:assert/strict';
import { createGenerator } from '../src/agent.mjs';
import { operationSubmission } from '../src/operation-submission.mjs';

function fixture(run, args = {}) {
  const handlers = new Map(), tools = new Map(), steered = [];
  let prompt;
  const session = { id: '' };
  const emit = (name, data) => handlers.get('session/event')?.(session, { type: name, data });
  const agent = { session, followup(message) { this.input = JSON.parse(message.content[0].text); }, cancel() {},
    steer: message => steered.push(message.content[0].text), whenIdle: () => run({ tools, handlers, emit, agent, steered, prompt }) };
  const ctx = { agents: { async create(options) {
    session.id = options.sessionId;
    options.setup({ tools: { restrict() {}, register: tool => tools.set(tool.name, tool) },
      systemPrompt: { section(section) { prompt = section.text; } }, on: (name, fn) => handlers.set(name, fn) });
    return { agent, dispose() {} };
  } } };
  return { steered, generate: () => createGenerator(ctx, '/tmp', message => message)({
    context: { source: { id: 's' } }, settings: {}, batch: { from: 0, to: 12, events: [], evidenceIndex: [] },
    signal: new AbortController().signal, readEvidence: seq => ({ seq, text: 'fixture' }), ...args,
  }) };
}

test('whole-draft admission schema and rules reject known malformed shapes', () => {
  const { generate, steered } = fixture(({ tools, prompt, steered, handlers }) => {
    const schema = tools.get('cognitive_submit').parameters.properties.changes.properties.operations.items;
    assert.equal(schema.required[0], 'type');
    assert.equal(schema.properties.object.properties.fields.type, 'object');
    assert.equal(schema.properties.patch.properties.fields.type, 'object');
    assert.deepEqual(schema.properties.object.required, ['id','type','title','evidence']);
    assert.deepEqual(schema.properties.object.properties.evidence.items.required, ['sourceId','seq']);
    assert.ok(schema.properties.object.properties.fields.properties.verification.properties.resolutions.items.properties.seq);
    assert.equal(schema.properties.placement.properties.parentId.description.includes('入口'), true);
    assert.match(prompt, /fields\.items 是分页数组/u);
    assert.match(prompt, /至少引用一条本批证据/u);
    assert.match(prompt, /关闭待核验事项要保留其他事项原文/u);
    const feedback = { code: 'object-fields', operation: 1 };
    steered.push(JSON.stringify(feedback));
    handlers.get('agent/turn-stopping')();
  }, { submission: 'tool' });
  return assert.rejects(generate(), { code: 'model-no-submit' });
});

test('staged submission exposes issued refs and safe rejection feedback', () => {
  const traces = [], staged = [];
  const submission = operationSubmission({ batch: { from: 3, to: 7 }, sourceId: 's',
    register: tool => tool, stageDraft: value => staged.push(value), finished: () => false,
    onInvalid: (error, metadata) => traces.push({ error, metadata }) });
  const schema = submission.tools.find(tool => tool.name === 'cognitive_object_create').parameters;
  assert.equal(schema.properties.evidenceRefs.items.pattern, '^E[0-9]+$');
  assert.equal(submission.issue(4), 'E4');
  assert.ok(submission.issued.has('E4'));
  return assert.rejects(submission.tools.find(tool => tool.name === 'cognitive_object_create').execute({
    object: { id: 'run', type: 'run', title: 'Trial' }, evidenceRefs: ['E4', 'E9'],
  }), { details: { rule: 'evidence-unissued', operation: 1 } });
});
