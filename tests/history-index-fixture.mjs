import { open, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Sources, digest } from '../src/sources.mjs';
import { historySdk } from '../src/history-format.mjs';

export const id = 'imported-synthetic-index-fixture';
export const source = { id: 's', kind: 'dsh', locator: id, cursor: -1, fingerprint: null };
export const header = { type: 'session', version: 4, id, createdAt: 1, isSeeded: false, delegationDepth: 0 };
export const user = (seq, text) => ({ type: 'user/message', seq, time: 100 + seq, surfaceOp: 'append',
  data: { id: `u${seq}`, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } } });
export const evidence = (seq, data = {}) => ({ type: 'plugin:fixture/observed', seq, time: 100 + seq, ignorable: true, data });
export const provenance = { type: 'plugin:session-importer/provenance', seq: 0, time: 1, ignorable: true,
  data: { sourceAgent: 'synthetic', sourceSessionId: 'original', sourceHash: digest('fixture'), mode: 'resume-lite', importedAt: 100,
    retainedTurns: 3, droppedTurns: 2, coverage: { version: 1, mode: 'resume-lite', observedTurns: 5, source: { agent: 'synthetic', sessionId: 'original', hash: digest('fixture') },
      retainedRanges: [{ start: 3, end: 5 }], omittedRanges: [{ start: 1, end: 2 }], importedSpan: 'partial',
      originalCompleteness: 'unknown', status: 'unknown' } } };
export const physical = event => JSON.stringify(historySdk().releasedV4SessionFormatCodec.encodeEvent(event)) + '\n';
export const headerLine = JSON.stringify(header) + '\n';

export function fixture(directory, compressed = false) {
  const file = join(directory, compressed ? 'session.v4.jsonl.zstd' : 'session.v4.jsonl');
  const io = { metadataBytes: 0, metadataCalls: 0 };
  const ctx = { sessionPersistence: {
    name: 'session-persistence-jsonl',
    async stat(sessionId) {
      if (sessionId !== id) throw Error('unselected source');
      // Model the installed stat() probe's first 8192-byte header read, and
      // actually perform/count it so the warm case does not claim zero I/O.
      const fd = await open(file, 'r');
      try { io.metadataBytes += (await fd.read(Buffer.alloc(8192), 0, 8192, 0)).bytesRead; io.metadataCalls++; }
      finally { await fd.close(); }
      return { header, location: { kind: 'jsonl', path: file }, sizeBytes: (await stat(file)).size, formatStatus: 'current' };
    },
    open() { throw Error('whole-transcript adapter called'); },
  } };
  return { file, ctx, io, sources: new Sources(ctx, [], { indexDirectory: join(directory, 'history-index') }) };
}
