import assert from 'node:assert/strict';
import { CognitiveStore } from '../src/store.mjs';
import { seedDemo } from '../src/demo.mjs';

async function call(page, path, body, secretaryId) {
  const url = new URL(`/api/${path}`, process.env.SECRETARY_TEST_URL);
  if (secretaryId) url.searchParams.set('secretaryId', secretaryId);
  const r = body ? await page.request.post(url.href, { data: body }) : await page.request.get(url.href);
  const result = await r.json();
  assert.equal(r.status(), 200, JSON.stringify(result)); return result;
}

export async function seedSession(page) {
  const { id, title, workspace } = await call(page, 'secretary-test/seed', {});
  assert.ok(id.startsWith('imported-synthetic-source-'));
  return { id, locator: id, kind: 'dsh', title, workspace };
}

export async function installGraph(page, secretaryId) {
  const { state } = await call(page, 'cognitive-secretary/state', null, secretaryId);
  const primary = state.sources[state.primarySourceId];
  assert.ok(primary?.locator.startsWith('imported-synthetic-source-') && Object.keys(state.sources).length === 1, 'synthetic single-primary workspace required');
  const seed = new CognitiveStore(':memory:');
  try {
    seedDemo(seed);
    const operations = seed.history(1)[0].operations.filter(op => ['object.create', 'placement.put', 'relation.put'].includes(op.type));
    for (const { object, placement, relation } of operations) {
      if (placement) placement.sourceId = primary.id;
      for (const ref of object?.evidence ?? relation?.evidence ?? []) ref.sourceId = primary.id;
    }
    await call(page, 'cognitive-secretary/commit', { expectedRevision: state.revision, summary: '合成回归图', operations }, secretaryId);
    return primary.id;
  } finally { seed.close(); }
}
