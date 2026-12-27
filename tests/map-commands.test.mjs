import test from 'node:test';
import assert from 'node:assert/strict';
import { renameTopic, insertionPoint, navigateTopic, branchIds, canReparent, reparentTopic } from '../src/map-commands.mjs';
import { CognitiveStore } from '../src/store.mjs';
const state = { objects: { o: { id: 'o', title: 'Shared' } }, placements: {
  root: { id: 'root', sourceId: 's', objectId: 'o', parentId: null, order: 0 },
  a: { id: 'a', sourceId: 's', objectId: null, label: 'Group', parentId: 'root', order: 1 },
  b: { id: 'b', sourceId: 's', objectId: 'o', parentId: 'root', order: 2 },
  c: { id: 'c', sourceId: 's', objectId: 'o', label: 'Alias', parentId: 'root', order: 3 },
} };
test('rename updates shared object identity, while group and alias edits stay local', () => {
  assert.deepEqual(renameTopic(state, 'b', 'Renamed'), [{ type: 'object.update', id: 'o', patch: { title: 'Renamed' } }]);
  assert.equal(renameTopic(state, 'a', 'Grouping')[0].placement.label, 'Grouping');
  assert.equal(renameTopic(state, 'c', 'Local alias')[0].type, 'placement.put');
  assert.deepEqual(renameTopic(state, 'b', 'Shared'), []);
  assert.throws(() => renameTopic(state, 'b', '   '));
});
test('sibling insertion preserves order and child insertion preserves parent identity', () => {
  assert.deepEqual(insertionPoint(state, 's', 'b', 'sibling'), { parentId: 'root', order: 2.5 });
  assert.deepEqual(insertionPoint(state, 's', 'b', 'child'), { parentId: 'b', order: 0 });
  assert.deepEqual(insertionPoint(state, 's', 'root', 'child'), { parentId: 'root', order: 4 });
});
test('keyboard navigation never selects hidden or other-source placements', () => {
  const visible = ['root', 'a', 'b'];
  assert.equal(navigateTopic(state, visible, 'b', 'ArrowUp'), 'a');
  assert.equal(navigateTopic(state, visible, 'b', 'ArrowLeft'), 'root');
  assert.equal(navigateTopic(state, visible, 'root', 'ArrowRight'), 'a');
  assert.equal(navigateTopic(state, visible, 'b', 'ArrowDown'), 'b');
});

const branchState = () => ({ ...structuredClone(state), placements: { ...structuredClone(state.placements),
  child: { id: 'child', sourceId: 's', parentId: 'a', objectId: 'o', order: 0, collapsed: true },
  hidden: { id: 'hidden', sourceId: 's', parentId: 'child', objectId: null, label: 'Hidden', order: 0 },
  foreign: { id: 'foreign', sourceId: 'other', parentId: null, objectId: 'o', order: 0 },
} });
test('reparent rejects cycles including hidden descendants, other sources and unchanged parent', () => {
  const s = branchState();
  assert.deepEqual([...branchIds(s, 'a')].sort(), ['a', 'child', 'hidden']);
  for (const target of ['a', 'child', 'hidden', 'foreign', 'missing', 'root', null]) assert.equal(canReparent(s, 'a', target), false);
  assert.equal(canReparent(s, 'a', 'b'), true);
  assert.deepEqual(reparentTopic(s, 'a', 'root'), []);
  assert.throws(() => reparentTopic(s, 'a', 'hidden'));
});
test('branch move changes only organization, leaving presentation out of the operation', () => {
  const s = branchState(); s.placements.b.collapsed = true;
  s.placements.a.position = { x: 30, y: 40 };
  const before = structuredClone(s), ops = reparentTopic(s, 'a', 'b');
  assert.equal(ops.length, 1); assert.equal(ops[0].type, 'placement.put');
  const moved = ops.find(op => op.placement.id === 'a').placement;
  assert.deepEqual(moved, { ...s.placements.a, parentId: 'b', order: 0 });
  assert.deepEqual(s, before);
});
test('drag command commits one revision without object/relationship changes and refuses stale base', t => {
  const store = new CognitiveStore(':memory:'); t.after(() => store.close());
  store.commit({ expectedRevision: 0, operations: [
    { type: 'source.add', source: { id: 's', kind: 'demo', title: 'Map', locator: 'demo' } },
    { type: 'object.create', object: { id: 'o', type: 'task', title: 'Shared' } },
    ...Object.values(state.placements).map(placement => ({ type: 'placement.put', placement })),
    { type: 'relation.put', relation: { id: 'r', from: 'o', to: 'o', kind: 'references', basis: 'fixture' } },
  ] });
  const base = store.read(), operations = reparentTopic(base, 'a', 'b');
  store.commit({ expectedRevision: base.revision, operations, summary: 'Move branch' });
  const after = store.read();
  assert.equal(after.revision, base.revision + 1);
  assert.deepEqual(after.objects, base.objects); assert.deepEqual(after.relations, base.relations);
  assert.equal(after.placements.a.parentId, 'b');
  assert.throws(() => store.commit({ expectedRevision: base.revision, operations }), { code: 'conflict' });
});
