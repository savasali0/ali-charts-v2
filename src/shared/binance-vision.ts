/**
 * Binance's public daily files (`data.binance.vision`, CORS `*`). Used when `fapi.binance.com` answers HTTP 451 and the site mirror
 * does not either. A day still under way is not published until the next morning, so today's trades still come from REST or the socket.
 */
import type { HistoryTrade } from './recovery.ts';

const DAY = 86_400_000;

export function visionDay(t: number): string { return new Date(t).toISOString().slice(0, 10); }

export function visionAggTradesUrl(symbol: string, day: string): string {
  return `https://data.binance.vision/data/futures/um/daily/aggTrades/${symbol}/${symbol}-aggTrades-${day}.zip`;
}
export function visionMetricsUrl(symbol: string, day: string): string {
  return `https://data.binance.vision/data/futures/um/daily/metrics/${symbol}/${symbol}-metrics-${day}.zip`;
}

/** Days whose files can cover [from, to): completed UTC days only. */
export function visionDays(from: number, to: number, now = Date.now()): string[] {
  const today = Math.floor(now / DAY) * DAY, out: string[] = [];
  for (let day = Math.floor(from / DAY) * DAY; day < to && day < today; day += DAY) out.push(visionDay(day));
  return out;
}

/** The first file of a zip, inflated. Supports stored and deflate entries. */
export async function unzipFirst(bytes: Uint8Array): Promise<string> {
  if (bytes.length < 30 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error('not a zip');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const method = view.getUint16(8, true), nameLen = view.getUint16(26, true), extraLen = view.getUint16(28, true);
  let compressed = view.getUint32(18, true);
  const start = 30 + nameLen + extraLen;
  if (!compressed) {
    // Sizes in a data descriptor: read the central directory at the end.
    const end = bytes.length - 22;
    const central = view.getUint32(end + 16, true);
    compressed = view.getUint32(central + 20, true);
  }
  const payload = bytes.subarray(start, start + compressed);
  if (method === 0) return new TextDecoder().decode(payload);
  if (method !== 8) throw new Error(`zip method ${method}`);
  const stream = new Blob([payload]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Response(stream).text();
}

/** aggTrades CSV rows inside [from, to), as recovery trades. `m` true means the buyer was the maker, so the taker sold. */
export function parseVisionAggTrades(csv: string, from: number, to: number, unit = 1): HistoryTrade[] {
  const out: HistoryTrade[] = [];
  for (const line of csv.split('\n')) {
    if (!line || line.startsWith('agg_trade_id')) continue;
    const [id, priceS, qtyS, , , timeS, maker] = line.split(',');
    const price = Number(priceS), qty = Number(qtyS), t = Number(timeS);
    if (!id || !(price > 0) || !(qty > 0) || !(t >= from && t < to)) continue;
    const side = maker === 'true' ? 'sell' : maker === 'false' ? 'buy' : null;
    if (!side) continue;
    out.push({ tradeId: id, side, price: price / unit, amount: qty * unit, notionalUsd: price * qty, t });
  }
  return out;
}

/** Metrics CSV: open interest in coins at `create_time` (UTC, `YYYY-MM-DD HH:MM:SS`). */
export function parseVisionMetrics(csv: string): { t: number; base: number }[] {
  const out: { t: number; base: number }[] = [];
  for (const line of csv.split('\n')) {
    if (!line || line.startsWith('create_time')) continue;
    const [when, , oi] = line.split(',');
    const t = Date.parse(`${when?.replace(' ', 'T')}Z`), base = Number(oi);
    if (t > 0 && base > 0) out.push({ t, base });
  }
  return out;
}

export async function fetchVisionAggTrades(symbol: string, from: number, to: number, unit = 1): Promise<HistoryTrade[]> {
  const out: HistoryTrade[] = [];
  // A long gap keeps the newest completed days only, so one recovery cannot hold every trade of a multi-day file set.
  for (const day of visionDays(from, to).slice(-3)) {
    const response = await fetch(visionAggTradesUrl(symbol, day), { signal: AbortSignal.timeout(60_000) });
    if (response.status === 404) continue;
    if (!response.ok) throw new Error(`Binance Vision agg trades HTTP ${response.status}`);
    const csv = await unzipFirst(new Uint8Array(await response.arrayBuffer()));
    for (const trade of parseVisionAggTrades(csv, from, to, unit)) out.push(trade);
  }
  return out;
}

export async function fetchVisionOi(symbol: string, from: number, to: number): Promise<{ t: number; base: number }[]> {
  const out: { t: number; base: number }[] = [];
  for (const day of visionDays(from, to)) {
    const response = await fetch(visionMetricsUrl(symbol, day), { signal: AbortSignal.timeout(20_000) });
    if (response.status === 404) continue;
    if (!response.ok) throw new Error(`Binance Vision metrics HTTP ${response.status}`);
    const csv = await unzipFirst(new Uint8Array(await response.arrayBuffer()));
    for (const row of parseVisionMetrics(csv)) if (row.t >= from && row.t <= to) out.push(row);
  }
  return out;
}
