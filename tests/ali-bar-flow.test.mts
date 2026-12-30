import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { windowAbsorption, type FlowBar } from '../src/shared/bar-flow.ts';

/** Seven quiet balanced bars of volume 100, then the bar under test (the window's heaviest). */
const quiet: FlowBar[] = Array.from({ length: 7 }, (_, i) => [i, 100, 101, 99, 100, 100, 50] as const);
const withBar = (b: FlowBar): FlowBar[] => [...quiet, b];

test('an absorbed bar counts by its volume in window medians, up to 2.5 of them', () => {
  // Sellers hit the bids, the close held: bullish. 1.2x, 2x and 9x the median volume.
  for (const [vol, points] of [[120, 0.18], [200, 0.3], [900, 0.375]] as const) {
    const r = windowAbsorption(withBar([7, 100, 101, 99, 100, vol, vol * 0.3]));
    assert.ok(Math.abs(r.abs - points) < 1e-9, `${vol}: ${r.abs}`);
    assert.equal(r.hits.length, 1); assert.ok(r.hits[0]!.delta < 0);
  }
  assert.ok(Math.abs(windowAbsorption(withBar([7, 100, 101, 99, 100, 200, 140])).abs + 0.3) < 1e-9, 'buyers absorbed is bearish');
});

test('a bar that closed with its flow, or whose flow was balanced, is not absorption', () => {
  assert.equal(windowAbsorption(withBar([7, 100, 101, 98, 98.2, 200, 60])).hits.length, 0);
  assert.equal(windowAbsorption(withBar([7, 100, 101, 99, 100, 200, 95])).hits.length, 0);
  assert.deepEqual(windowAbsorption([]), { abs: 0, hits: [] });
});

test('the panel and the backtest behind its percentages read the same absorption rule', () => {
  for (const f of ['src/app/ali/order-flow.ts', 'tools/ali/edge-research/bias.mjs', 'tools/ali/edge-research/panel.mjs']) {
    const s = readFileSync(f, 'utf8');
    assert.match(s, /import \{[^}]*\bwindowAbsorption\b[^}]*\} from '[^']*shared\/bar-flow\.ts'/, f);
    assert.match(s, /windowAbsorption\(/, f);
  }
});
