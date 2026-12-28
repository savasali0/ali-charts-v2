/**
 * Recent liquidations a venue publishes over REST, for a page that has just opened and has recorded none yet.
 * OKX `liquidation-orders` is public, pages back with `after`, and answers with CORS. Sizes are contracts: `contract` is coins per contract.
 * The live socket uses the same side and price rules (shared/venues.ts).
 */
import type { LiquidationEvent } from './liquidations.ts';

const num = (v: unknown): number => typeof v === 'number' ? v : typeof v === 'string' && v !== '' ? Number(v) : NaN;
const rec = (v: unknown): Record<string, unknown> | null => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;

export function okxLiquidationUrl(uly: string, after?: number): string {
  const base = `https://www.okx.com/api/v5/public/liquidation-orders?instType=SWAP&uly=${encodeURIComponent(uly)}&state=filled&limit=100`;
  return after && after > 0 ? `${base}&after=${after}` : base;
}

/** `BTC-USDT-SWAP` → `BTC-USDT`. */
export function okxUnderlying(symbol: string): string | null {
  const m = /^(.+)-SWAP$/.exec(symbol);
  return m ? m[1]! : null;
}

/** Rows of one OKX answer for `instId`, as the live connector reports them. Null when the answer is not a page. */
export function parseOkxLiquidations(body: unknown, instId: string, instrumentId: string, contract: number): LiquidationEvent[] | null {
  const root = rec(body);
  if (!root || root.code !== '0' || !Array.isArray(root.data)) return null;
  const out: LiquidationEvent[] = [];
  for (const item of root.data) {
    const row = rec(item);
    if (!row || row.instId !== instId) continue;
    for (const detail of Array.isArray(row.details) ? row.details : []) {
      const d = rec(detail); if (!d) continue;
      const side = d.posSide === 'long' ? 'long' : d.posSide === 'short' ? 'short' : d.side === 'sell' ? 'long' : d.side === 'buy' ? 'short' : null;
      const price = num(d.bkPx), amount = num(d.sz) * contract, t = num(d.ts);
      if (side && price > 0 && amount > 0 && Number.isFinite(t)) out.push({ instrumentId, t, side, price, amount, notionalUsd: price * amount, kind: 'fill' });
    }
  }
  return out;
}

/** A few pages of OKX liquidations, newest first, stopping at `since` or `pages`. */
export async function fetchOkxLiquidations(opts: { symbol: string; instrumentId: string; contract: number; since: number; pages?: number; signal?: AbortSignal }): Promise<LiquidationEvent[]> {
  const uly = okxUnderlying(opts.symbol);
  if (!uly || !(opts.contract > 0)) return [];
  const pages = opts.pages ?? 4;
  const found: LiquidationEvent[] = [];
  let after: number | undefined;
  for (let i = 0; i < pages; i++) {
    const timeout = AbortSignal.timeout(10_000);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    let response: Response;
    try { response = await fetch(okxLiquidationUrl(uly, after), { signal, cache: 'no-store' }); }
    catch { break; }
    if (!response.ok) break;
    const body = await response.json().catch(() => null);
    const rows = parseOkxLiquidations(body, opts.symbol, opts.instrumentId, opts.contract);
    if (!rows) break;
    const page = body && typeof body === 'object' && Array.isArray((body as { data?: unknown }).data) ? (body as { data: unknown[] }).data.length : 0;
    for (const row of rows) if (row.t >= opts.since) found.push(row);
    let oldest = Infinity;
    for (const item of (body as { data: unknown[] }).data) {
      const details = item && typeof item === 'object' ? (item as { details?: unknown }).details : null;
      if (!Array.isArray(details)) continue;
      for (const detail of details) {
        const t = num(detail && typeof detail === 'object' ? (detail as { ts?: unknown }).ts : undefined);
        if (t > 0 && t < oldest) oldest = t;
      }
    }
    // Stop on the page OKX returned, not on how many details survived the filter for this contract.
    if (page < 100 || !(oldest < Infinity) || oldest <= opts.since) break;
    after = oldest;
  }
  return found;
}
