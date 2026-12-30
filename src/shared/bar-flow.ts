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
