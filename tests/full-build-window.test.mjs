import assert from 'node:assert/strict';
import test from 'node:test';
import { timelineStart, compactPages } from '../src/full-build-window.mjs';
import { defaultFullBuildPolicy, resolveFullBuildPolicy } from '../src/full-build-config.mjs';

test('timelineStart only drops a trailing run of timeline dispatches', () => {
  const dispatch = (stage, text = '') => ({ role: 'user', content: [{ type: 'text', text: JSON.stringify({ framework: 'f', stage, instruction: 'i', input: { text } }) }] });
  const messages = [dispatch('briefing'), dispatch('timeline', 'a'), dispatch('timeline', 'b')];
  assert.equal(timelineStart(messages), 1);
  assert.equal(timelineStart([...messages, dispatch('skeleton')]), -1);
  assert.equal(timelineStart([dispatch('briefing'), dispatch('timeline', 'a'), dispatch('skeleton')], true), 2);
  assert.equal(timelineStart([{ role: 'user', content: 'plain' }]), -1);
});

test('compactPages replaces only whole previous timeline dispatches and keeps the checkpoint compact', () => {
  const appended = [];
  const big = { framework: 'f', stage: 'timeline', instruction: 'i', input: { pad: 'x'.repeat(60000) } };
  const dispatch = { role: 'user', content: JSON.stringify(big) };
  const messages = [{ role: 'user', content: 'briefing' }, dispatch, { ...dispatch }];
  const session = {
    deriveMessages: () => messages,
    surface: { nodes: ['n0', 'n1', 'n2'] },
    append: (type, message, options) => appended.push({ type, message, options }),
  };
  const checkpoint = { stage: 'timeline', userMessages: 2, position: { seq: 10, part: 0 }, timeline: [{ title: 't', refs: [1] }] };
  assert.equal(compactPages(session, m => m, checkpoint, 'timeline'), true);
  assert.equal(appended.length, 1);
  assert.deepEqual(appended[0].options.surfaceOp, { op: 'replace', startSeq: 'n1', endSeq: 'n2' });
  assert.ok(appended[0].message.content[0].text.includes('时间线检查点'));
  const small = { ...session, deriveMessages: () => [{ role: 'user', content: 'briefing' }, { role: 'user', content: JSON.stringify({ framework: 'f', stage: 'timeline', instruction: 'i', input: {} }) }], surface: { nodes: ['n0', 'n1'] } };
  assert.equal(compactPages(small, m => m, checkpoint, 'timeline'), false, 'below threshold keeps the pages');
  assert.equal(compactPages(session, m => m, { ...checkpoint, stage: 'fill' }, 'reconcile'), false, 'reconcile needs a saved draft');
});

test('default full-build policy is frozen and unknown fields fall back', () => {
  assert.equal(defaultFullBuildPolicy.coverageReview, 'reconcile-owners');
  assert.equal(defaultFullBuildPolicy.branchMode, 'split');
  assert.equal(defaultFullBuildPolicy.pageDelivery, 'pull');
  assert.equal(defaultFullBuildPolicy.candidatePolicy, null);
  assert.equal(defaultFullBuildPolicy.ownershipPolicy, null);
  const p = resolveFullBuildPolicy({ coverageReview: 'reconcile-once' });
  assert.equal(p.coverageReview, 'reconcile-once');
  assert.equal(p.compact, true);
  assert.ok(Object.isFrozen(p));
});
