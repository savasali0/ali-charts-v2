/**
 * How a public venue answers from this network, and the books we can still read when its REST snapshot cannot.
 *
 * Measured 2026-12-28 from a restricted region:
 * - `api.binance.com` and `stream.binance.com` refuse the connection or answer HTTP 451. Binance's own market-data
 *   hosts (`data-api.binance.vision`, `data-stream.binance.vision`) serve the same public spot routes.
 * - `fapi.binance.com` answers HTTP 451. The same public futures routes answer on `www.binance.com` (CORS `*`),
 *   so a page retries that host before falling back. If both refuse, the websocket on `fstream.binance.com`
 *   still pushes `@depth20@100ms`, and each frame is the current top 20 (absolute sizes).
 * - `api.bybit.com` answers HTTP 403 ("CloudFront … block access from your country") for the full-book snapshot.
 *   `orderbook.1000` (linear) and `orderbook.200` (spot) still arrive, snapshot first, on `stream.bybit.com`.
 */

export const BINANCE_SPOT_MARKET_REST = 'https://data-api.binance.vision';
/** Origin only. Callers that append `/ws/<stream>` use this; `binanceSpotStream` adds that prefix. */
export const BINANCE_SPOT_MARKET_WS_ORIGIN = 'wss://data-stream.binance.vision';

export function binanceSpotStream(stream: string): string {
  return `${BINANCE_SPOT_MARKET_WS_ORIGIN}/ws/${stream}`;
}

/** Same path on Binance's site host, which answered public futures REST from a region where `fapi.binance.com` returned 451. */
export function binanceFuturesMirror(url: string): string | null {
  const prefix = 'https://fapi.binance.com';
  if (!url.startsWith(`${prefix}/`)) return null;
  const path = url.slice(prefix.length);
  // Only the public futures routes that answered on the site host. Other fapi paths stay on fapi.
  if (!path.startsWith('/fapi/') && !path.startsWith('/futures/data/')) return null;
  return `https://www.binance.com${path}`;
}

/** Set after `fapi.binance.com` refuses this page, so later requests go straight to the host that answers. */
let futuresRestBlocked = false;
export function noteFuturesRestBlocked(): void { futuresRestBlocked = true; }
/** The futures REST URL to ask: the site mirror once the usual host has refused this page. */
export function binanceFuturesRest(url: string): string {
  return futuresRestBlocked ? (binanceFuturesMirror(url) ?? url) : url;
}

/** Futures WebSocket API: its `depth` method returns the same 1,000-level snapshot and `lastUpdateId` as the REST book. */
export const BINANCE_PERP_SOCKET_API = 'wss://ws-fapi.binance.com/ws-fapi/v1';

/** One depth snapshot over the futures WebSocket API. Null when the socket fails or the answer is not a book. */
export function binanceDepthOverSocket(symbol: string, limit = 1000, timeoutMs = 10_000): Promise<{ lastUpdateId: number; bids: [number, number][]; asks: [number, number][] } | null> {
  return new Promise(resolve => {
    let settled = false;
    const finish = (value: { lastUpdateId: number; bids: [number, number][]; asks: [number, number][] } | null): void => { if (settled) return; settled = true; clearTimeout(timer); try { socket.close(); } catch { /* already closed */ } resolve(value); };
    const socket = new WebSocket(BINANCE_PERP_SOCKET_API);
    const timer = setTimeout(() => finish(null), timeoutMs);
    socket.onopen = () => socket.send(JSON.stringify({ id: 'depth', method: 'depth', params: { symbol, limit } }));
    socket.onmessage = event => {
      try {
        const body = JSON.parse(String(event.data)) as { status?: number; result?: { lastUpdateId?: number; bids?: unknown; asks?: unknown } };
        const result = body.result, lastUpdateId = Number(result?.lastUpdateId);
        const bids = rowList(result?.bids), asks = rowList(result?.asks);
        finish(body.status === 200 && lastUpdateId > 0 && bids && asks ? { lastUpdateId, bids, asks } : null);
      } catch { finish(null); }
    };
    socket.onerror = () => finish(null);
    socket.onclose = () => finish(null);
  });
}

/** USD-M partial book: absolute top 20, so it does not need the geo-blocked REST snapshot. */
export function binanceTopDepthUrl(symbol: string): string {
  return `wss://fstream.binance.com/public/ws/${symbol.toLowerCase()}@depth20@100ms`;
}

/** Bybit's websocket-native book. Spot stops at 200 levels; linear and inverse publish 1,000. */
export function bybitCappedTopic(category: 'linear' | 'spot' | 'inverse', symbol: string): string {
  return `orderbook.${category === 'spot' ? 200 : 1000}.${symbol}`;
}

/** HTTP 451, or a 403 whose body says the country is blocked. A bare 403 is not enough (it is also a bad path). */
export function locationBlocked(status: number, body = ''): boolean {
  if (status === 451) return true;
  if (status !== 403) return false;
  return /restricted location|block access from your country/i.test(body);
}

/** The same test for an error a REST client already threw (`status` plus `message`). */
export function locationBlockedError(error: unknown): boolean {
  const record = error !== null && typeof error === 'object' ? error as { status?: unknown; statusCode?: unknown; message?: unknown; body?: unknown } : null;
  const status = Number(record?.status ?? record?.statusCode);
  const message = [error instanceof Error ? error.message : typeof record?.message === 'string' ? record.message : '', typeof record?.body === 'string' ? record.body : ''].join(' ');
  if (Number.isFinite(status) && locationBlocked(status, message)) return true;
  return /HTTP 451|restricted location|block access from your country/i.test(message);
}

const rowList = (value: unknown): [number, number][] | null => {
  if (!Array.isArray(value)) return null;
  const out: [number, number][] = [];
  for (const row of value) {
    if (!Array.isArray(row) || row.length < 2) return null;
    const price = Number(row[0]), amount = Number(row[1]);
    if (!(price > 0) || !Number.isFinite(price) || !Number.isFinite(amount) || amount < 0) return null;
    out.push([price, amount]);
  }
  return out;
};

/** Absolute top-of-book levels from a Binance `@depth20` frame, or null when it is not one. */
export function binanceTopLevels(message: unknown): { bids: [number, number][]; asks: [number, number][] } | null {
  const m = message !== null && typeof message === 'object' ? message as Record<string, unknown> : null;
  if (!m || m.e !== 'depthUpdate') return null;
  const bids = rowList(m.b ?? m.bids), asks = rowList(m.a ?? m.asks);
  if (!bids || !asks) return null;
  return { bids, asks };
}

export interface BybitCappedFrame { type: 'snapshot' | 'delta'; u: number; bids: [number, number][]; asks: [number, number][] }

/** A Bybit `orderbook.200` or `orderbook.1000` frame for `symbol`, or null for any other topic. */
export function bybitCappedFrame(message: unknown, symbol: string): BybitCappedFrame | null {
  const m = message !== null && typeof message === 'object' ? message as Record<string, unknown> : null;
  if (!m) return null;
  const topic = typeof m.topic === 'string' ? m.topic : '';
  const matched = /^orderbook\.(200|1000)\.(.+)$/.exec(topic);
  if (!matched || matched[2] !== symbol) return null;
  if (m.type !== 'snapshot' && m.type !== 'delta') return null;
  const data = m.data !== null && typeof m.data === 'object' ? m.data as Record<string, unknown> : null;
  if (!data || data.s !== symbol) return null;
  const u = Number(data.u);
  const bids = rowList(data.b), asks = rowList(data.a);
  if (!Number.isSafeInteger(u) || u < 1 || !bids || !asks) return null;
  return { type: m.type, u, bids, asks };
}
