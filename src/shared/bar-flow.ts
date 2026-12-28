/**
 * One kline's taker split, as Binance publishes it: `volume` is the bar's base volume and `takerBuy` the part buyers took.
 * Sellers absorbed a bar when the aggressive side was selling; the dollars that met the bids are that selling, not the net delta.
 */
export function absorbedUsd(who: 'Sellers' | 'Buyers', volume: number, takerBuy: number, price: number): number {
  const coins = who === 'Sellers' ? volume - takerBuy : takerBuy;
  return coins > 0 && price > 0 ? coins * price : 0;
}
