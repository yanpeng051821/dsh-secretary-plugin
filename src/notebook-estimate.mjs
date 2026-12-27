// Local planning estimate in RMB, not a quote or a spending limit. Approximate
// tokenization of projected dialogue only. No tokenizer or model call is needed.
export function tokens(text) {
  const wide = text.match(/[^\x00-\x7f]/gu)?.length ?? 0;
  return (text.length - wide) * 0.29 + wide * 0.68;
}

// Flash off-peak RMB per million tokens. Only repeated prompt prefixes are
// candidates for cache hits. Reading and review have different instructions.
function cost(input, prefix, output, hitRate) {
  const cached = prefix * hitRate;
  return input + (prefix - cached) + cached * 0.02 + output * 4;
}

export function estimateNotebookCost(blocks, { spent = 0, done = 0, peak = false } = {}) {
  const segments = blocks.length;
  const start = Math.max(0, Math.min(segments, Math.trunc(done) || 0));
  let low = 0, high = 0, sections = 0, sourceTokens = 0, context = 0;
  for (let i = 0; i < segments; i++) {
    const block = blocks[i];
    const text = block.map(row => row.body).join(' ');
    const chars = text.length - (block.length - 1);
    const size = tokens(text);
    sourceTokens += size;
    const review = block.length >= 3 || chars >= 280;
    // Most drafts group one to three questions. The second pass reads the
    // draft as well as the same rows and the preceding 680 characters.
    const questions = block.filter(row => row.name === '用户').length;
    const parts = Math.min(3, 1 + chars / 4600 + Math.max(0, questions - 1) * 0.18);
    sections += parts;
    if (i >= start) {
      const rows = size + context + 25 * block.length;
      const prefix = 460 + (review ? 400 : 0);
      const draft = parts * Math.min(360, 90 + size * 0.65);
      const input = review ? 2 * rows + draft : rows;
      const output = review ? draft * 2.1 : draft;
      // Low assumes shorter answers and repeated prefix hits. High allows
      // longer drafts, denser tokenization, cold prefixes and some retries.
      low += cost(input * 0.90, prefix, output * 0.75, i ? 0.8 : 0);
      high += cost(input * 1.18, prefix, output * 1.40, 0) * 1.22;
    }
    context = tokens(text.slice(-680));
  }

  // done counts completed writing/review blocks only. Their sections still
  // participate in directory windows (27 new, up to 60 old chapters) and lead.
  const count = Math.round(sections);
  if (count > 1) {
    for (let offset = 0; offset < count; offset += 27) {
      const fresh = Math.min(27, count - offset);
      const existing = Math.min(60, offset / 3);
      const input = fresh * 150 + existing * 82;
      low += cost(input * 0.85, 390, 14 * fresh, offset ? 0.8 : 0);
      high += cost(input * 1.2, 390, 30 * fresh, 0) * 1.3;
    }
  }
  if (segments) {
    const lead = Math.min(sourceTokens, 5200) + Math.min(count, 20) * 92;
    low += cost(lead * 0.85, 260, 160, 0);
    high += cost(lead * 1.2, 260, 420, 0) * 1.2;
  }
  const total = amount => spent + Math.round(amount) * (peak ? 2 : 1) / 1e6;
  return { segments, low: total(low), high: total(high), spent };
}
