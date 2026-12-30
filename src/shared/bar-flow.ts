/**
 * One kline's taker split, as Binance publishes it: `volume` is the bar's base volume and `takerBuy` the part buyers took.
 * Sellers absorbed a bar when the aggressive side was selling; the dollars that met the bids are that selling, not the net delta.
 */
export function absorbedUsd(who: 'Sellers' | 'Buyers', volume: number, takerBuy: number, price: number): number {
  const coins = who === 'Sellers' ? volume - takerBuy : takerBuy;
  return coins > 0 && price > 0 ? coins * price : 0;
}

/**
 * A heavy one-sided bar is absorbed only when the close did not travel with the takers.
 * A trend bar that closes in the delta's direction is not absorption, even if the body is small relative to a long wick
 * only when that close still followed the flow. The close must fail to cover 20% of the bar's range in the delta's direction.
 */
export function barAbsorbed(open: number, high: number, low: number, close: number, delta: number): boolean {
  if (!(delta !== 0) || !(high >= low)) return false;
  const range = Math.max(1e-9, high - low);
  const followed = (close - open) * Math.sign(delta) >= range * 0.2;
  return !followed;
}

/** A kline as the order-flow inputs read it: [open time, open, high, low, close, volume, taker buy volume]. */
export type FlowBar = readonly [t: number, open: number, high: number, low: number, close: number, volume: number, takerBuy: number];
/** One absorbed bar's points at its window's median volume, and the most a heavier bar's volume (in medians) can multiply them by. */
export const ABS_POINTS = 0.15, ABS_VOLX_MAX = 2.5;
export interface AbsorbedBar<T> { bar: T; delta: number; volX: number }
/**
 * A window's absorption input (-1 to 1, sellers absorbed positive) and the bars behind it: volume in the window's top quarter, taker flow at
 * least 12 % one-sided (bars level with the cutoff count too; the median of an even window is the upper middle bar), and a close that did not travel with the takers. Read by the live panel (order-flow.ts) and by the backtest behind its
 * percentages (tools/ali/edge-research), so the two cannot drift apart. Changing it means measuring those percentages again.
 */
export function windowAbsorption<T extends FlowBar>(bars: readonly T[]): { abs: number; hits: AbsorbedBar<T>[] } {
  const vols = bars.map(k => k[5]).sort((x, y) => x - y), heavy = vols[Math.floor(vols.length * 0.75)] ?? Infinity, medV = vols[Math.floor(vols.length / 2)] ?? 0;
  let abs = 0; const hits: AbsorbedBar<T>[] = [];
  for (const bar of bars) {
    const delta = 2 * bar[6] - bar[5];
    if (bar[5] < heavy || !(bar[5] > 0) || Math.abs(delta) / bar[5] < 0.12 || !barAbsorbed(bar[1], bar[2], bar[3], bar[4], delta)) continue;
    const volX = medV > 0 ? bar[5] / medV : 1;
    abs += (delta < 0 ? ABS_POINTS : -ABS_POINTS) * Math.min(ABS_VOLX_MAX, volX);
    hits.push({ bar, delta, volX });
  }
  return { abs: Math.max(-1, Math.min(1, abs)), hits };
}
