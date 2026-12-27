import { fail } from './store.mjs';

export async function inspectHistory(sources, source, signal) {
  if (!source || source.kind !== 'dsh') fail('invalid', '仅 DSH 主会话支持本地索引核对');
  // Inspect the verified index without moving the checkpoint or waking the model.
  return sources.index.withSource(source, view => {
    const firstEventAt = view.count ? view.get(0).evidence.time : null;
    const lastEventAt = view.count > 1 ? view.get(view.count - 1).evidence.time : firstEventAt;
    return { cursor: source.cursor, totalEvents: view.count, firstEventAt, lastEventAt, checkedAt: new Date().toISOString() };
  }, { signal });
}
