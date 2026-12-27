const stages = new Set(['admission', 'source-read', 'context', 'agent', 'agent-create', 'dispatch', 'model-step', 'model-response', 'evidence-read',
  'cognition-read', 'decode', 'stage', 'retry', 'draft-check', 'source-check', 'commit', 'review']);
const outcomes = new Set(['started', 'passed', 'failed', 'skipped', 'interrupted']);
const codes = new Set(['configuration', 'pending', 'conflict', 'read-only', 'stopped', 'missing', 'invalid',
  'invalid-output', 'forbidden', 'protected', 'approval', 'cycle', 'unsupported', 'source-changed', 'index-corrupt',
  'too-large', 'cancelled', 'batch-failed', 'draft-rejected', 'model-tool-json', 'model-submit-json', 'model-no-submit',
  'model-output-limit', 'model-context-limit', 'model-step-limit', 'model-request', 'model-timeout', 'model-response-invalid',
  'decode-size', 'decode-envelope', 'decode-json', 'decode-shape', 'read-budget', 'evidence-range', 'evidence-unissued',
  'empty-after-rejection', 'operation-limit', 'operation-shape', 'operation-denied', 'summary-shape', 'object-scope',
  'object-exists', 'object-target-missing', 'object-evidence', 'object-fields', 'object-value', 'change-required',
  'relation-evidence', 'relation-value', 'placement-value',
  'placement-source', 'placement-object', 'relation-endpoints', 'evidence-shape', 'evidence-scope', 'kit-size',
  'kit-json', 'kit-operation', 'kit-graph', 'placement-parent-missing', 'placement-cycle', 'placement-parent-source',
  'placement-target-missing', 'placement-label', 'placement-archive', 'relation-target-missing',
  'verification-shape', 'verification-evidence', 'verification-no-pending', 'measurement-owner','relation-semantics','ownership-basis','ungrounded-placeholder','closure-subject',
  'completed', 'stop', 'tool-use', 'max-tokens', 'blocked', 'error', 'recovered-commit', 'accepted', 'rejected']);
const nonnegative = ['attempt', 'operation', 'seq', 'step', 'characters', 'entries', 'operations', 'referenceCount', 'revision',
  'inputTokens', 'outputTokens', 'offset', 'elapsedMs'];
const kinds = new Set(['types', 'organization', 'objects', 'object', 'field', 'evidence_refs', 'relations', 'history', 'batch_evidence']);
const operationTypes = new Set(['object.create', 'object.update', 'relation.put', 'placement.put']);
const objectTypes = new Set(['task', 'event', 'resource', 'configuration', 'run', 'observation', 'artifact', 'insight', 'constraint', 'issue', 'other']);
const relationKinds = new Set(['belongs_to', 'uses_config', 'observes', 'other']);
const referenceScopes = new Set(['prior-unread', 'current-unissued', 'future', 'malformed']);
const MAX_ENTRIES = 160;

export const traceCode = (value, fallback = 'batch-failed') => codes.has(value) ? value : fallback;

// Persist only allowlisted metadata, never tool arguments, snippets, or raw error strings.
export function appendTrace(run, stage, outcome, details = {}) {
  if (!stages.has(stage) || !outcomes.has(outcome)) return;
  const entry = { at: new Date().toISOString(), stage, outcome };
  if (codes.has(details.code)) entry.code = details.code;
  if (kinds.has(details.kind)) entry.kind = details.kind;
  for (const key of nonnegative) if (Number.isSafeInteger(details[key]) && details[key] >= 0) entry[key] = details[key];
  for (const key of ['from', 'to', 'cursor']) if (Number.isSafeInteger(details[key]) && details[key] >= -1) entry[key] = details[key];
  for (const key of ['digest', 'rulesDigest']) if (typeof details[key] === 'string' && /^[a-f0-9]{64}$/.test(details[key])) entry[key] = details[key];
  for (const key of ['agentId', 'proposalId']) if (typeof details[key] === 'string' &&
    /^(?:cognitive-secretary-)?[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(details[key])) entry[key] = details[key];
  if (typeof details.truncated === 'boolean') entry.truncated = details.truncated;
  if (Array.isArray(details.references)) entry.references = details.references.filter(seq => Number.isSafeInteger(seq) && seq >= 0).slice(0, 12);
  if (Array.isArray(details.referenceScopes)) entry.referenceScopes = [...new Set(details.referenceScopes.filter(value => referenceScopes.has(value)))].slice(0, 4);
  for (const [key, vocabulary] of [['operationTypes', operationTypes], ['objectTypes', objectTypes], ['relationKinds', relationKinds]]) {
    if (Array.isArray(details[key])) entry[key] = [...new Set(details[key].filter(value => typeof value === 'string' && value)
      .map(value => vocabulary.has(value) ? value : key === 'operationTypes' ? null : 'other').filter(Boolean))].slice(0, 12);
  }
  run.trace ??= [];
  if (run.trace.length >= MAX_ENTRIES) {
    const redundant = run.trace.findIndex((row, index) => index >= 8 &&
      ['model-step', 'model-response'].includes(row.stage) && ['started', 'passed'].includes(row.outcome));
    run.trace.splice(redundant >= 0 ? redundant : 8, 1);
    run.traceDropped = (run.traceDropped ?? 0) + 1;
  }
  run.trace.push(entry);
}

export const diagnostic = (rule, operation) => ({ rule, operation });
export const errorTrace = error => ({
  code: traceCode(error?.details?.rule, traceCode(error?.code)),
  operation: error?.details?.operation,
});
