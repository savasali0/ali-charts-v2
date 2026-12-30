import test, { mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { OrderFlowEngine, OfSource, OfResult, OfTf } from '../src/app/ali/order-flow.ts';
import { OF_DEFAULTS, type OfPrefs } from '../src/app/ali/prefs.ts';
import type { HlwData, HlwFeed, HlwLevel } from '../src/app/ali/hl-wallets.ts';
import type { LiqEstimate } from '../src/app/ali/layers.ts';
import type { Grouped } from '../src/app/panes/levels-data.ts';
import type { AppState, CandleRow } from '../src/app/store.ts';

// The panel's file listens for keys as it loads: a window that takes the listener is all it needs here.
Object.assign(globalThis, { window: globalThis.window ?? { addEventListener: () => {} } });
const { OrderFlowEngine: Engine, biasOf, edgeText, heldBias, primaryTf, srcText, OF_TFS, OF_HORIZONS, OF_HYST } = await import('../src/app/ali/order-flow.ts');

// The engine is run whole, through its own source interface: a set clock, klines answered by a stand-in for fetch, and hand-made books and maps.
const NOW = Date.UTC(2026, 10, 18, 12), M5 = 300_000, H1 = 3_600_000;

/** One kline: open, high, low, close, volume and the part takers bought. */
type Bar = [o: number, h: number, l: number, c: number, v: number, buy: number];
type Order = [px: number, side: 'bid' | 'ask', usd: number];
/** A resting cluster of the liquidation estimate: its row's middle price and USD, shorts' or longs'. */
type Cluster = [px: number, side: 'short' | 'long', usd: number];
interface World { price: number; symbol: string | null; klines: Record<string, Bar[]>; orders: Order[]; clusters: Cluster[]; hl: HlwLevel[] | null; ml: { sl: number[][]; liq: number[][] } | null; candles: CandleRow[] | null; replay: boolean }

const TF_MS: Record<string, number> = Object.fromEntries(OF_TFS.map(t => [t.id, t.tfMs]));
let asked: string[] = [];
const realFetch = globalThis.fetch;
beforeEach(() => { asked = []; mock.timers.enable({ apis: ['Date'], now: NOW }); });
afterEach(() => { mock.timers.reset(); globalThis.fetch = realFetch; });

/** Flat candles (100, a range of 1, so an ATR of 1) up to the clock's bar. */
const flatCandles = (): CandleRow[] => Array.from({ length: 40 }, (_, i): CandleRow => [NOW - (39 - i) * M5, 100, 100.5, 99.5, 100, 10]);

function bookOf(orders: readonly Order[], step: number, p0: number, p1: number): Grouped {
  const bin0 = Math.floor(p0 / step), nBins = Math.ceil(p1 / step) - bin0, bid = new Float32Array(nBins), ask = new Float32Array(nBins);
  for (const [px, side, usd] of orders) { const i = Math.floor(px / step) - bin0; if (i >= 0 && i < nBins) (side === 'bid' ? bid : ask)[i]! += usd; }
  return { ids: ['x'], step, bin0, nBins, bid: [bid], ask: [ask], totalBid: bid, totalAsk: ask };
}
function estimateOf(clusters: readonly Cluster[]): LiqEstimate {
  const p0 = 80, step = 0.1, rows = 400, lastLong = new Float32Array(rows), lastShort = new Float32Array(rows);
  for (const [px, side, usd] of clusters) (side === 'long' ? lastLong : lastShort)[Math.floor((px - p0) / step)]! += usd;
  return { t0: 0, tf: M5, cols: 0, p0, step, rows, long: new Float32Array(0), short: new Float32Array(0), lastLong, lastShort, max: 1, source: 'oi', key: '', levs: '', sweeps: [] };
}
function world(over: Partial<World> = {}): World {
  return { price: 100, symbol: null, klines: {}, orders: [], clusters: [], hl: null, ml: null, candles: null, replay: false, ...over };
}
/** An engine over `w` (which a test may change between reads), its klines already answered so that the first read has them. */
async function engineOn(w: World): Promise<OrderFlowEngine> {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input)); asked.push(url.pathname);
    const id = url.searchParams.get('interval') ?? '', bars = w.klines[id], ms = TF_MS[id] ?? 0;
    if (!url.pathname.endsWith('/klines') || !bars) return new Response('{}', { status: 404 });
    // Binance's own layout: the open time, OHLC and volume as text, and the taker-bought volume tenth. The last bar ends at the clock.
    return Response.json(bars.map(([o, h, l, c, v, buy], i) => [NOW - (bars.length - i) * ms, `${o}`, `${h}`, `${l}`, `${c}`, `${v}`, 0, '0', 0, `${buy}`, '0', '0']));
  }) as typeof fetch;
  const src: OfSource = {
    state: () => ({ mark: { price: w.price, asOf: Date.now() }, timeframe: '5m', candles: w.candles ?? flatCandles() }) as unknown as AppState,
    book: (step, p0, p1) => w.orders.length ? bookOf(w.orders, step, p0, p1) : null,
    flow: { get: () => undefined }, flowIds: () => [],
    hl: { get data(): HlwData | null { return w.hl && { coin: 'T', hl: 'T', updated: Date.now(), mid: w.price, wallets: { followed: 1, profitable: 1, holders: 1, profHolders: 1 }, longNtl: 0, shortNtl: 0, levels: w.hl }; } } as unknown as HlwFeed,
    liq: () => w.clusters.length ? estimateOf(w.clusters) : null,
    ml: () => w.ml && { mid: w.price, step: 0.1, updated: Date.now(), ...w.ml },
    symbol: () => w.symbol, now: () => Date.now(), replay: () => w.replay,
  };
  const e = new Engine(src);
  for (const t of OF_TFS) e.klines.get(t.id);
  for (const id of Object.keys(w.klines)) for (let k = 0; k < 200 && !e.klines.get(id); k++) await new Promise(r => setImmediate(r));
  for (const id of Object.keys(w.klines)) assert.ok(e.klines.get(id), `${id} klines were read`);
  return e;
}
const P: OfPrefs = { ...OF_DEFAULTS };
function read(e: OrderFlowEngine, p: OfPrefs = P): OfResult { const r = e.run(p); assert.ok(r); return r; }
const tf = (r: OfResult, id: string): OfTf => r.tfs.find(t => t.id === id)!;
const input = (t: OfTf, name: string) => t.reasons.find(r => r.name === name)!;
const near = (a: number, b: number, what = '', eps = 1e-6): void => assert.ok(Math.abs(a - b) < eps, `${what} ${a} is not ${b}`);
const times = <T,>(n: number, x: T): T[] => Array.from({ length: n }, () => x);
/** The 5m reading of twelve bars, a whole window. Too short a history for a usual lean, so the measured BTC and gold sizes stand in. */
async function five(bars: Bar[], price = 100): Promise<OfTf> { return tf(read(await engineOn(world({ price, symbol: 'TESTUSDT', klines: { '5m': bars } }))), '5m'); }

const EVEN: Bar = [100, 101, 99, 100, 10, 5];
/** Takers 10 % one-sided: read by the CVD input (0.1 × 4 = 0.4), under the 12 % an absorbed bar needs. */
const BOUGHT: Bar = [100, 101, 99, 100, 10, 5.5], SOLD: Bar = [100, 101, 99, 100, 10, 4.5];
/** What the 5m fallback sizes turn one unit of weighted score into, in points (OF_SLIGHT / the usual lean). */
const UNIT = 5 / 0.57;

// ---- scoring --------------------------------------------------------------------------------------------------------------------------

test('no price or fewer than 20 candles: no reading', async () => {
  const w = world({ candles: flatCandles().slice(-19) }), e = await engineOn(w);
  assert.equal(e.run(P), null);
  w.candles = null; assert.ok(e.run(P));
  w.price = 0; w.candles = flatCandles().map(c => { const d = [...c] as CandleRow; d[4] = 0; return d; });
  assert.equal(e.run(P), null); assert.equal(e.result, null);
});

test('the CVD input is four times the taker imbalance, against its usual size, at its 35 % weight', async () => {
  const t = await five(times(12, BOUGHT)), cvd = input(t, 'CVD trend');
  near(cvd.score, 0.4); near(cvd.pts, 0.35 * (0.4 / 0.36) * UNIT);
  assert.equal(input(t, 'Price trend').score, 0); assert.equal(input(t, 'Delta divergence').score, 0); assert.equal(input(t, 'Absorption').score, 0);
  near(t.raw * 100, cvd.pts, 'the edge is the inputs\' points');
});

test('the price input is the move over a typical one for the window, at its 35 % weight', async () => {
  // A typical bar spans 2, so twelve of them typically move 2 × √(12 / 4); half of that reads 0.5.
  const t = await five(times(12, EVEN), 100 + Math.sqrt(3)), ps = input(t, 'Price trend');
  near(ps.score, 0.5); near(ps.pts, 0.35 * (0.5 / 0.7) * UNIT); assert.equal(input(t, 'CVD trend').score, 0);
});

test('a price move the takers did not back is a divergence against it; one they backed is none', async () => {
  const up = 100 + Math.sqrt(3);
  const bear = input(await five(times(12, SOLD), up), 'Delta divergence');
  near(bear.score, -0.45); near(bear.pts, 0.15 * -3 * UNIT, 'an input counts at most three times its usual size'); assert.equal(bear.value, 'bearish');
  const bull = input(await five(times(12, BOUGHT), 100 - Math.sqrt(3)), 'Delta divergence');
  near(bull.score, 0.45); assert.equal(bull.value, 'bullish');
  assert.equal(input(await five(times(12, BOUGHT), up), 'Delta divergence').score, 0);
});

test('trades covering under half the window shrink the reading in proportion', async () => {
  const whole = await five(times(12, BOUGHT)), half = await five(times(6, BOUGHT)), quarter = await five(times(3, BOUGHT));
  near(half.raw, whole.raw); near(quarter.raw, whole.raw / 2); assert.equal(quarter.covered, 900);
});

test('the live book nudges the short timeframes by capped points and never the long ones', async () => {
  const r = read(await engineOn(world({ orders: [[99.51, 'bid', 5e6]] })));
  const pts = Object.fromEntries(r.tfs.map(t => [t.id, input(t, 'Book imbalance').pts]));
  assert.deepEqual(pts, { '5m': 1.5, '15m': 1.5, '1h': 0.75, '4h': 0, '1d': 0, '1w': 0 });
  assert.equal(r.imbalance.side, 'bid');
  const sold = read(await engineOn(world({ orders: [[100.51, 'ask', 5e6]] })));
  assert.equal(input(tf(sold, '5m'), 'Book imbalance').pts, -1.5); assert.equal(sold.imbalance.side, 'ask');
});

test('a wall pulled while the price was away counts for ten minutes; one the price came to does not', async () => {
  const small: Order[] = [[99.31, 'bid', 1e5], [99.71, 'bid', 1e5], [100.31, 'ask', 1e5], [100.71, 'ask', 1e5]], wall: Order = [99.51, 'bid', 5e6];
  const pulledAt = async (price: number): Promise<{ r: OfResult; e: OrderFlowEngine }> => {
    const w = world({ orders: [...small, wall] }), e = await engineOn(w);
    read(e); mock.timers.tick(40_000); read(e);
    w.orders = small; w.price = price; mock.timers.tick(2_000); read(e); mock.timers.tick(2_000);
    return { r: read(e), e };
  };
  const { r, e } = await pulledAt(100);
  assert.deepEqual(r.pulls, { bid: 1, ask: 0 }); near(input(tf(r, '5m'), 'Pulled walls').pts, -1 / 3);
  mock.timers.tick(600_000); assert.deepEqual(read(e).pulls, { bid: 0, ask: 0 });
  assert.deepEqual((await pulledAt(99.5)).r.pulls, { bid: 0, ask: 0 });
});

// ---- absorption -----------------------------------------------------------------------------------------------------------------------

/** Eleven even bars around one of volume `v` with `share` of it one-sided (negative: sellers), closing at `close`. */
const withHeavy = (v: number, share: number, close = 100): Bar[] => [...times(6, EVEN), [100, 101, 99, close, v, v * (1 + share) / 2] as Bar, ...times(5, EVEN)];

test('absorbed sellers read bullish and absorbed buyers bearish, with where, how much and how one-sided', async () => {
  const t = await five(withHeavy(20, -0.4)), a = t.absorption[0]!;
  near(input(t, 'Absorption').score, 0.3); assert.equal(t.absorption.length, 1);
  assert.equal(a.who, 'Sellers'); near(a.px, 99.5); near(a.usd, 14 * 100); near(a.volX, 2); near(a.share, 0.4);
  assert.equal(a.t, NOW - 6 * M5); assert.equal(a.tf, '5m'); assert.equal(a.secs, 300);
  const u = await five(withHeavy(20, 0.4)), b = u.absorption[0]!;
  near(input(u, 'Absorption').score, -0.3); assert.equal(b.who, 'Buyers'); near(b.px, 100.5); near(b.usd, 14 * 100);
});

test('an absorbed bar weighs 0.15 per median volume, up to 2.5 of them, and all of them together at most 1', async () => {
  const score = async (bars: Bar[]): Promise<number> => input(await five(bars), 'Absorption').score;
  near(await score(withHeavy(15, -0.4)), 0.225);
  near(await score(withHeavy(25, -0.4)), 0.375);
  near(await score(withHeavy(80, -0.4)), 0.375);
  const sold: Bar = [100, 101, 99, 100, 30, 9];
  near(await score([...times(8, EVEN), ...times(4, sold)]), 1);
  // One of each side cancels.
  near(await score([...times(10, EVEN), sold, [100, 101, 99, 100, 30, 21]]), 0);
});

test('absorption adds its points at its 15 % weight', async () => {
  const abs = input(await five(withHeavy(20, -0.4)), 'Absorption');
  near(abs.pts, 0.15 * (0.3 / 0.13) * UNIT);
});

test('not absorbed: the close went with the takers, the flow was near even, or the bar was light', async () => {
  assert.equal((await five(withHeavy(20, -0.4, 99.5))).absorption.length, 0);
  assert.equal((await five(withHeavy(20, -0.4, 99.7))).absorption.length, 1, 'a close under a fifth of the range their way is still held');
  assert.equal((await five(withHeavy(20, -0.1))).absorption.length, 0);
  assert.equal((await five(withHeavy(9, -0.4))).absorption.length, 0);
});

test('the newest six absorptions are listed, newest first', async () => {
  const t = await five(times(12, [100, 101, 99, 100, 10, 3] as Bar));
  assert.deepEqual(t.absorption.map(a => a.t), [1, 2, 3, 4, 5, 6].map(k => NOW - k * M5));
});

// ---- bias -----------------------------------------------------------------------------------------------------------------------------

test('an edge reads as its whole percent: under 5 neutral, 5 to 9 slightly, 10 and over the side', () => {
  assert.deepEqual([0, 0.044, 0.046, 0.094, 0.096, 0.5].map(biasOf), ['Neutral', 'Neutral', 'Slightly bullish', 'Slightly bullish', 'Bullish', 'Bullish']);
  assert.deepEqual([-0.044, -0.046, -0.094, -0.096].map(biasOf), ['Neutral', 'Slightly bearish', 'Slightly bearish', 'Bearish']);
  assert.deepEqual([0.06, -0.12, 0.004, -0.004].map(edgeText), ['+6 %', '−12 %', '0 %', '0 %']);
});

test('a label holds until the edge is past its band by the hysteresis', () => {
  const m = OF_HYST;
  assert.equal(heldBias(null, 0.06), 'Slightly bullish');
  assert.equal(heldBias('Neutral', 0.05 + m - 0.001), 'Neutral'); assert.equal(heldBias('Neutral', 0.05 + m + 0.001), 'Slightly bullish');
  assert.equal(heldBias('Bullish', 0.1 - m + 0.001), 'Bullish'); assert.equal(heldBias('Bullish', 0.1 - m - 0.001), 'Slightly bullish');
  assert.equal(heldBias('Bearish', -0.1 + m - 0.001), 'Bearish'); assert.equal(heldBias('Bearish', 0.2), 'Bullish');
});

test('the chart\'s timeframe reads as the nearest of the six at or under it', () => {
  assert.deepEqual([60_000, M5, 1_800_000, H1, 2 * H1, 30 * 24 * H1].map(ms => primaryTf(ms).id), ['5m', '5m', '15m', '1h', '1h', '1w']);
});

test('a timeframe leaning as it usually does reads 5 %, whatever the size of its inputs', async () => {
  for (const buy of [5.5, 5.2]) {
    const t = await five(times(200, [100, 101, 99, 100, 10, buy] as Bar));
    assert.ok(t.typicalFrom >= 20); near(t.typical, 0.35); near(t.edge, 0.05); assert.equal(t.bias, 'Slightly bullish');
  }
});

/** Every timeframe with a whole window of one-sided bars, and the price moved the same way. */
const allTfs = (bar: Bar): Record<string, Bar[]> => Object.fromEntries(OF_TFS.map(t => [t.id, times(Math.round(t.winSec * 1000 / t.tfMs), bar)]));

test('price and takers up on every timeframe is Bullish, the mirrored market Bearish by the same edge', async () => {
  const up = read(await engineOn(world({ price: 103, symbol: 'TESTUSDT', klines: allTfs(BOUGHT) })));
  const dn = read(await engineOn(world({ price: 97, symbol: 'TESTUSDT', klines: allTfs(SOLD) })));
  assert.equal(up.bias, 'Bullish'); assert.equal(up.agree, 6); assert.equal(up.leaning, 6); assert.ok(up.score > 0 && up.confidence > 0);
  assert.equal(dn.bias, 'Bearish'); near(dn.edge, -up.edge); near(dn.score, -up.score); assert.equal(dn.confidence, up.confidence);
  assert.match(up.insights[0]!, /^Bullish overall/);
});

test('the overall edge weighs the higher timeframes more, and one timeframe alone stays a faint lean', async () => {
  const only = async (id: string): Promise<OfResult> => read(await engineOn(world({ price: 103, symbol: 'TESTUSDT', klines: { [id]: allTfs(BOUGHT)[id]! } })));
  const sum = OF_TFS.reduce((a, t) => a + t.weight, 0);
  for (const id of ['5m', '1w']) { const r = await only(id); near(r.edge, tf(r, id).edge * OF_TFS.find(t => t.id === id)!.weight / sum, id); assert.equal(r.leaning, 1); }
  const r = await only('5m'); assert.equal(tf(r, '5m').bias, 'Slightly bullish'); assert.equal(r.bias, 'Neutral'); assert.ok(r.confidence < tf(r, '5m').confidence / 5);
});

test('a timeframe\'s edge follows a new reading over its time constant instead of jumping', async () => {
  const w = world({ symbol: 'TESTUSDT', klines: { '5m': times(12, EVEN) } }), e = await engineOn(w);
  assert.equal(tf(read(e), '5m').edge, 0);
  w.price = 103; mock.timers.tick(1_000);
  const t = tf(read(e), '5m'); near(t.edge, t.raw * (1 - Math.exp(-1_000 / t.tau))); assert.ok(t.raw > 0.02);
});

// ---- liquidity targets ----------------------------------------------------------------------------------------------------------------

const MAP: Cluster[] = [[105.05, 'short', 10e6], [107.05, 'short', 4e6], [95.05, 'long', 8e6], [92.05, 'long', 3e6]];
const pxs = (r: OfResult, side: 'above' | 'below'): number[] => r.levels.filter(l => l.side === side).map(l => Math.round(l.px * 100) / 100);

test('short liquidations above the price and long ones below it are the levels, each side largest first', async () => {
  // The other side's estimate on either side of the price is not liquidity to reach for: left out.
  const r = read(await engineOn(world({ clusters: [...MAP, [104.05, 'long', 50e6], [96.05, 'short', 50e6]] })));
  assert.deepEqual(pxs(r, 'above'), [105.05, 107.05]); assert.deepEqual(pxs(r, 'below'), [95.05, 92.05]);
  const top = r.levels[0]!; assert.ok(top.lo < top.px && top.px < top.hi); near(top.total, 10e6); near(top.share, 10 / 14);
});

test('the settings say how many levels a side draws; clusters under a twentieth of the largest are dropped', async () => {
  const w = world({ clusters: [...MAP, [103.05, 'short', 0.4e6]] });
  const r = read(await engineOn(w), { ...P, bsl: 1, ssl: 0 });
  assert.deepEqual(pxs(r, 'above'), [105.05]); assert.deepEqual(pxs(r, 'below'), []); assert.equal(r.all.length, 4);
});

test('neighbouring rows join one level, centred by their money', async () => {
  const r = read(await engineOn(world({ clusters: [[105.05, 'short', 6e6], [105.15, 'short', 3e6]] })));
  assert.equal(r.all.length, 1); near(r.all[0]!.px, (105.05 * 6 + 105.15 * 3) / 9, '', 1e-4); near(r.all[0]!.total, 9e6);
});

test('the $ shown counts only recorded money on the level\'s own side, never the estimate', async () => {
  const lv = (px: number, k: HlwLevel['k'], side: 'L' | 'S', ntl: number): HlwLevel => ({ px, k, side, ntl, p: 1, w: '', lev: 1, entry: 100 });
  const w = world({ clusters: MAP, orders: [[105.05, 'ask', 1e6], [95.05, 'bid', 2e6]],
    hl: [lv(105.05, 'liq', 'S', 3e5), lv(105.05, 'sl', 'S', 2e5), lv(105.05, 'tp', 'S', 7e5), lv(105.05, 'sl', 'L', 9e5), lv(95.05, 'liq', 'L', 4e5)] });
  const at = (r: OfResult, px: number) => r.all.find(l => Math.abs(l.px - px) < 0.2)!;
  const r = read(await engineOn(w)), a = at(r, 105.05), b = at(r, 95.05);
  assert.deepEqual(a.realSrc, { liq: 3e5, stops: 2e5, book: 1e6, every: false }); assert.equal(a.real, 1.5e6);
  assert.deepEqual(b.realSrc, { liq: 4e5, stops: 0, book: 2e6, every: false }); assert.equal(b.real, 2.4e6);
  assert.match(srcText(a), /model estimate .*not counted/);
  // MarketLens (every wallet; [bucket, usd, n, of longs, of shorts]) takes the followed wallets' place: shorts' above, longs' below.
  w.ml = { liq: [[1050.5, 9e6, 3, 8e6, 1e6], [950.5, 9e6, 3, 8e6, 1e6]], sl: [[1050.5, 5e6, 2, 1e6, 4e6]] };
  const m = read(await engineOn(w));
  assert.deepEqual(at(m, 105.05).realSrc, { liq: 1e6, stops: 4e6, book: 1e6, every: true }); assert.deepEqual(at(m, 95.05).realSrc, { liq: 8e6, stops: 0, book: 2e6, every: true });
});

test('a level starts at the last candle that reached it; one the live candle took is no level', async () => {
  const candles = flatCandles(); candles[10] = [candles[10]![0], 100, 105.5, 99.5, 100, 10];
  const r = read(await engineOn(world({ clusters: MAP, candles })));
  assert.equal(r.levels[0]!.from, candles[10]![0]); assert.equal(r.levels[1]!.from, candles[0]![0]);
  const live = flatCandles(); live[39] = [live[39]![0], 100, 105.5, 99.5, 100, 10];
  assert.deepEqual(pxs(read(await engineOn(world({ clusters: MAP, candles: live }))), 'above'), [107.05]);
});

test('chances stay within 1 to 99 %, grow with the horizon and shrink with distance', async () => {
  const r = read(await engineOn(world({ clusters: MAP })));
  for (const l of r.all) {
    const ps = OF_HORIZONS.map(H => l.p[H.id]!);
    assert.ok(ps.every((p, i) => p >= 1 && p <= 99 && (i === 0 || p >= ps[i - 1]!)), `${l.px}: ${ps.join(' ')}`);
    assert.equal(l.chance, Math.round(ps.reduce((a, p, i) => a + p * OF_HORIZONS[i]!.weight, 0) / 10));
  }
  const by = (px: number) => r.all.find(l => Math.abs(l.px - px) < 0.01)!;
  assert.ok(by(105.05).p4 > by(107.05).p4); assert.ok(by(95.05).p4 > by(92.05).p4);
});

test('the next target is the likeliest sizeable level, not the largest and not a small near one', async () => {
  const r = read(await engineOn(world({ clusters: [[107.05, 'short', 20e6], [104.05, 'short', 5e6], [102.05, 'short', 1.5e6]] })));
  assert.deepEqual(pxs(r, 'above'), [107.05, 104.05, 102.05]);
  near(r.next!.px, 104.05); assert.ok(r.insights.some(x => /Likely next target: buy-side liquidity/.test(x))); assert.ok(r.insights.some(x => x.startsWith('Largest cluster')));
});

test('a level inside the noise band is listed as at price, last, and never drawn or targeted', async () => {
  const r = read(await engineOn(world({ clusters: [[100.55, 'short', 30e6], [105.05, 'short', 10e6]] })));
  assert.deepEqual(pxs(r, 'above'), [105.05]); near(r.next!.px, 105.05);
  assert.equal(r.all.at(-1)!.atPrice, true); near(r.all.at(-1)!.px, 100.55);
});

test('between reads a level eases to its new size, gives its place only to one half as large again, and goes once reached', async () => {
  const w = world({ clusters: [[105.05, 'short', 10e6], [107.05, 'short', 8e6]] }), e = await engineOn(w), one = { ...P, bsl: 1 };
  assert.deepEqual(pxs(read(e, one), 'above'), [105.05]);
  w.clusters = [[105.05, 'short', 10e6], [107.05, 'short', 13e6]]; mock.timers.tick(30_000);
  const r = read(e, one); near(r.all.find(l => l.px > 107)!.total, 8e6 + (1 - Math.exp(-1)) * 5e6, '', 1); assert.deepEqual(pxs(r, 'above'), [105.05]);
  w.clusters = [[105.05, 'short', 10e6], [107.05, 'short', 40e6]]; mock.timers.tick(30_000);
  assert.deepEqual(pxs(read(e, one), 'above'), [107.05]);
  w.price = 105.05; mock.timers.tick(2_000);
  assert.ok(!read(e, one).all.some(l => l.side === 'above' && l.px < 106));
});

test('a level no longer read fades and is gone after two minutes', async () => {
  const w = world({ clusters: MAP }), e = await engineOn(w); read(e);
  w.clusters = MAP.filter(c => c[0] !== 107.05);
  const held = (): number | undefined => read(e).all.find(l => Math.abs(l.px - 107.05) < 0.01)?.total;
  mock.timers.tick(60_000); near(held()!, 4e6 * Math.exp(-1), '', 1);
  mock.timers.tick(61_000); assert.equal(held(), undefined);
});

test('another symbol starts afresh, and a replay reads no live book or wallets', async () => {
  const wallets: HlwLevel[] = [{ px: 105.05, k: 'liq', side: 'S', ntl: 3e5, p: 1, w: '', lev: 1, entry: 100 }];
  const w = world({ symbol: 'AUSDT', clusters: MAP, orders: [[99.51, 'bid', 5e6]], hl: wallets }), e = await engineOn(w);
  assert.ok(read(e).levels.some(l => l.real > 0));
  w.symbol = 'BUSDT'; w.clusters = [[106.05, 'short', 1e6]]; w.orders = []; w.hl = null;
  assert.deepEqual(read(e).all.map(l => Math.round(l.px * 100) / 100), [106.05]);
  w.replay = true; w.orders = [[99.51, 'bid', 5e6]]; w.hl = wallets;
  const r = read(e); assert.equal(r.replay, true); assert.equal(r.imbalance.bid, 0); assert.ok(r.all.every(l => l.real === 0));
  assert.equal(input(tf(r, '5m'), 'Book imbalance').value, 'live only');
});
