import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateNotebookCost as estimate } from '../src/notebook-estimate.mjs';

function block(...lines) {
  return lines.map((body, i) => ({
    n: i + 1, name: i ? '助手' : '用户', day: '2026-01-01', body,
  }));
}

test('空任务只有已付费用，短笔记也有正数范围', () => {
  assert.deepEqual(estimate([], { spent: 0.23, peak: true }), {
    segments: 0, low: 0.23, high: 0.23, spent: 0.23,
  });
  const result = estimate([block('试印')]);
  assert.equal(result.segments, 1);
  assert.equal(result.spent, 0);
  assert.ok(0 < result.low && result.low < result.high);
});

test('回读条件与引擎一致，按正文长度和行数触发，不计拼接空格', () => {
  const two = estimate([block('纸'.repeat(139), '墨'.repeat(140))]);
  const byLength = estimate([block('纸'.repeat(139), '墨'.repeat(141))]);
  const byRows = estimate([block('纸'.repeat(139), '墨'.repeat(139), '样')]);
  for (const bound of ['low', 'high']) {
    assert.ok(byLength[bound] > two[bound] * 1.3);
    assert.ok(byRows[bound] > two[bound] * 1.3);
  }
});

test('中英文按不同密度估算，同长度的中文和更长的正文需要更多预算', () => {
  const english = estimate([block('book'.repeat(1000))]);
  const chinese = estimate([block('目录'.repeat(2000))]);
  const long = estimate([block('目录'.repeat(3000))]);
  for (const bound of ['low', 'high']) {
    assert.ok(english[bound] < chinese[bound] && chinese[bound] < long[bound]);
  }
});

test('只估算剩余分段，峰时只加倍未来开支，已付费用始终只计一次', () => {
  const blocks = Array.from({ length: 8 }, () => block('图录校对'.repeat(800)));
  const fresh = estimate(blocks);
  const half = estimate(blocks, { done: 4 });
  const spent = 1.234;
  const peak = estimate(blocks, { done: 4, spent, peak: true });
  const written = estimate(blocks, { done: blocks.length });
  assert.equal(peak.spent, spent);
  for (const bound of ['low', 'high']) {
    assert.ok(fresh[bound] > half[bound] && half[bound] > written[bound]);
    assert.equal(peak[bound], spent + half[bound] * 2);
    assert.ok(written[bound] > 0); // Directory and lead are still pending.
  }
});

test('合成长会话的目录和导读单独计入，跨窗口后仍随节数增长', () => {
  const blocks = Array.from({ length: 824 }, () =>
    block('图录试印'.repeat(500), 'printing '.repeat(225)));
  const all = estimate(blocks);
  const writingDone = estimate(blocks, { done: 824 });
  const short = estimate(blocks.slice(0, 30), { done: 30 });
  assert.equal(all.segments, 824);
  assert.ok(0 < all.low && all.low < all.high && Number.isFinite(all.high));
  assert.ok(writingDone.low > short.low && writingDone.high < all.low);
  assert.deepEqual(estimate(blocks, { done: 825 }), writingDone);
});
