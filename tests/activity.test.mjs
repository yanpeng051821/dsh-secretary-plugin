import assert from 'node:assert/strict';
import test from 'node:test';
import { CognitiveStore } from '../src/store.mjs';

test('startup mode and auto-start are first-class settings', () => {
  const store = new CognitiveStore(':memory:');
  const state = store.read();
  assert.equal(state.settings.startMode, null);
  assert.equal(state.settings.autoStart, false);
  const result = store.commit({ expectedRevision: state.revision, operations: [{ type: 'settings.update',
    patch: { startMode: 'full', autoStart: true } }] });
  assert.equal(result.state.settings.startMode, 'full');
  assert.equal(result.state.settings.autoStart, true);
  assert.throws(() => store.commit({ expectedRevision: result.revision, operations: [{ type: 'settings.update',
    patch: { startMode: 'unknown' } }] }), { code: 'invalid' });
});
