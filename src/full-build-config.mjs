// One frozen default for the full-build engine. Historical experiment modes
// stay readable for resuming old checkpoints but are not the default.
export const defaultFullBuildPolicy = Object.freeze({
  coverageReview: 'reconcile-owners',
  branchMode: 'split',
  pageDelivery: 'pull',
  candidatePolicy: null,
  ownershipPolicy: null,
  layeredReview: false,
  compact: true,
});
// Modes that were built and tested as experiments. Old jobs may still carry
// them (runFullBuild keeps resuming them); new runs should use the default.
export const legacyFullBuildModes = Object.freeze([
  'reconcile-once', 'reconcile-blocks', 'reconcile-near', 'reconcile-conditions', 'reconcile-context',
  'reconcile-focus', 'reconcile-route', 'reconcile-uniform', 'reconcile-lines', 'reconcile-sections',
  'reconcile-grounded', 'history-search', 'history-guided', 'history-packet',
]);
export function resolveFullBuildPolicy(input = {}) {
  const p = { ...defaultFullBuildPolicy, ...input };
  return Object.freeze({
    coverageReview: p.coverageReview ?? null,
    branchMode: p.branchMode ?? null,
    pageDelivery: p.pageDelivery ?? 'pull',
    candidatePolicy: p.candidatePolicy ?? null,
    ownershipPolicy: p.ownershipPolicy ?? null,
    layeredReview: !!p.layeredReview,
    compact: p.compact !== false,
  });
}
