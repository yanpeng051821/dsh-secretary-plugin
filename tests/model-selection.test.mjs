import test from 'node:test';
import assert from 'node:assert/strict';
import { modelSelection, modelDirectory } from '../src/model-selection.mjs';
import { CognitiveStore } from '../src/store.mjs';

test('empty selection follows current host defaults without storing credentials or freezing defaults', () => {
  let selection = { provider: 'host', model: 'first', reasoningEffort: 'high', apiKey: 'SECRET' };
  const ctx = { agentDefaultModel: { currentSelection: () => selection } };
  assert.deepEqual(modelSelection(ctx, {}), { provider: 'host', model: 'first', reasoningEffort: 'high' });
  selection = { provider: 'other', model: 'second' };
  assert.deepEqual(modelSelection(ctx, { provider: '', model: '' }), selection);
  assert.deepEqual(modelSelection(ctx, { provider: 'own', model: 'fixed', reasoningEffort: 'low' }), { provider: 'own', model: 'fixed', reasoningEffort: 'low' });
  assert.throws(() => modelSelection(ctx, { provider: 'own' }), { code: 'configuration' });
  assert.throws(() => modelSelection({}, {}), { code: 'configuration' });
});

test('directory projects only model metadata, isolates failures and retains missing saved defaults', async () => {
  const ctx = { sessionController: {
    modelCatalog: async () => ({ default: { provider: 'gone', model: 'saved', apiKey: 'SECRET' }, groups: [{ id: 'p', name: 'Provider', apiKey: 'SECRET', models: [{ id: 'm', name: 'Model', apiKey: 'SECRET', reasoning: { defaultEffort: 'high', efforts: [{ id: 'high', name: 'High', apiKey: 'SECRET' }] } }] }], failures: [{ id: 'failed', message: 'SECRET' }] }),
  } };
  const result = await modelDirectory(ctx);
  assert.deepEqual(result.default, { provider: 'gone', model: 'saved' });
  assert.equal(result.groups[0].models[0].reasoning.defaultEffort, 'high');
  assert.equal(result.failures[0].id, 'failed');
  assert.equal(JSON.stringify(result).includes('SECRET'), false);
});

test('legacy stores accept reasoning effort and returning to platform inheritance', t => {
  const store = new CognitiveStore(':memory:'); t.after(() => store.close());
  store.commit({ expectedRevision: 0, operations: [{ type: 'settings.update', patch: { provider: 'p', model: 'm', reasoningEffort: 'high' } }] });
  store.commit({ expectedRevision: 1, operations: [{ type: 'settings.update', patch: { provider: '', model: '', reasoningEffort: '' } }] });
  assert.equal(store.read().settings.model, '');
  assert.throws(() => store.commit({ expectedRevision: 2, operations: [{ type: 'settings.update', patch: { apiKey: 'SECRET' } }] }), { code: 'invalid' });
});
