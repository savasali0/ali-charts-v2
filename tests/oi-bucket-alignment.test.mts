import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregateOi, bucketStart, MONTH_MS, WEEK_MS } from '../src/shared/series.ts';

test('open interest weeks and months use the same calendar buckets as candles', () => {
  const monday = Date.UTC(2026, 0, 5);
  const wednesday = monday + 2 * 86_400_000;
  const bars = aggregateOi([
    { base: 1, observationTimestamp: wednesday },
    { base: 3, observationTimestamp: wednesday + 3 * 86_400_000 },
  ], WEEK_MS);
  assert.equal(bars.length, 1);
  assert.equal(bars[0]![0], monday);
  assert.equal(bars[0]![0], bucketStart(wednesday, WEEK_MS));
  assert.deepEqual(bars[0]!.slice(1), [1, 3, 1, 3]);
  const months = aggregateOi([
    { base: 4, observationTimestamp: Date.UTC(2026, 0, 20) },
    { base: 5, observationTimestamp: Date.UTC(2026, 1, 2) },
  ], MONTH_MS);
  assert.deepEqual(months.map(bar => bar[0]), [Date.UTC(2026, 0, 1), Date.UTC(2026, 1, 1)]);
});
