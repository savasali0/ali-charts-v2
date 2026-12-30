import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chooseHistory, decodeHour, heldOf, HOUR_MS, importHistory } from '../src/app/browser/history-import.ts';
import { BTC_STEP, HourWriter, hoursFrom, recordingSteps, storesFor } from '../src/server/ali/history-recorder.mts';
import { BTC, EXTRA_COINS } from '../src/shared/coins.ts';
import { DepthRecorder } from '../src/shared/recorder.ts';
import { relayUrl } from '../src/app/ali/relay.ts';

const HOUR = 1_795_244_400_000;

test('the Mac recorder writes hour files the page reads back whole', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ali-hist-'));
  const now = HOUR + 30 * 60_000;
  const w = new HourWriter(dir, 'XAU', 7, () => now), s = storesFor(w);
  const t = HOUR + 60_000;
  s.columns.save('okx:XAU', { t, n: 12, bins: new Int32Array([10, 11, 12]), bid: new Float32Array([5, 6, 0]), ask: new Float32Array([0, 0, 7]) }, 0.5);
  // Saved again: the newer copy replaces the older one.
  s.columns.save('okx:XAU', { t, n: 12, bins: new Int32Array([10, 11, 12]), bid: new Float32Array([5, 6, 1]), ask: new Float32Array([0, 0, 7]) }, 0.5);
  s.flow.save([{ inst: 'okx:XAU', t, buy: new Float32Array(60).fill(2), sell: new Float32Array(60).fill(1), px: new Float32Array(60).fill(3500) }], 0);
  s.liquidations.save([{ t: t + 5, id: 'okx:XAU', side: 'long', price: 3500, usd: 10_000, reported: 3499, kind: 'fill' }], 0);
  s.oi.save([{ venue: 'hyperliquid', t, base: 100, quote: 350_000, at: t + 1 }], 0);
  s.prints.save([{ t: t + 9, id: 'okx:XAU', side: 'buy', price: 3500.5, usd: 60_000 }], 0);
  s.coverage.save([{ inst: 'okx:XAU', metric: 'trades', from: HOUR - 600_000, to: t + 30_000, kind: 'live' }], 0);
  s.footprint.save([{ inst: 'okx:XAU', t, step: 0.5, bins: [[7000, 100, 50, 2, 1]], stats: { buyN: 2, sellN: 1, buy: [100, 0, 0, 0, 0, 0, 0, 0], sell: [50, 0, 0, 0, 0, 0, 0, 0], big: [] } }], 0);
  s.absorption.save([{ id: 'okx:XAU', side: 'buy', price: 3500, t0: t, steps: [[2, 1000, 3, t, t + 1000]] }], [{ id: 'okx:XAU', t, n: 5, mean: 1, m2: 0.5, floor: 100 }], 0);
  w.flush();
  const file = fs.readFileSync(path.join(dir, 'v1', 'xau', 'm1', `${HOUR}.bin`));
  const d = decodeHour(file.buffer.slice(file.byteOffset, file.byteOffset + file.length));
  assert.ok(d);
  assert.equal(d.hour, HOUR);
  assert.equal(d.columns.length, 1);
  assert.deepEqual([...d.columns[0]!.column.bid], [5, 6, 1]);
  assert.equal(d.rows.flow.length, 1);
  assert.equal(d.rows.liquidations[0]!.price, 3500);
  assert.equal(d.rows.oi[0]!.base, 50, 'Hyperliquid open interest is kept on one side');
  assert.equal(d.rows.prints[0]!.usd, 60_000);
  assert.deepEqual(d.rows.coverage.map(c => [c.from, c.to]), [[HOUR, t + 30_000]], 'a stretch is cut at the hour');
  assert.equal(d.rows.footprint[0]!.bins[0]![1], 100);
  assert.equal(d.rows.absorption.length, 1);
  assert.equal(d.rows.absorptionMinutes.length, 1);
  const latest = JSON.parse(fs.readFileSync(path.join(dir, 'v1', 'xau', 'latest.json'), 'utf8'));
  assert.equal(latest.open, HOUR);
  assert.equal(latest.steps['okx:XAU'], 0.5);
  assert.ok(HOUR % HOUR_MS === 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('exchange addresses go through the relay, anything else does not', () => {
  const o = 'https://mac.example.ts.net:8443';
  assert.equal(relayUrl('https://fapi.binance.com/fapi/v1/depth?symbol=XAUUSDT', o), `${o}/ali-relay/h/fapi.binance.com/fapi/v1/depth?symbol=XAUUSDT`);
  assert.equal(relayUrl('wss://stream.binance.com:9443/ws', o), 'wss://mac.example.ts.net:8443/ali-relay/w/stream.binance.com:9443/ws');
  assert.equal(relayUrl('https://cdn.paddle.com/x.js', o), null);
  assert.equal(relayUrl('https://mac.example.ts.net:8443/ali-hl/XAU.json', o), null);
  assert.equal(relayUrl('https://evilbinance.com/x', o), null);
});

test('BTC is recorded on the public grid, and a restart keeps the grid the files are on', () => {
  const fresh = recordingSteps(BTC, {});
  assert.equal(fresh.size, 11);
  assert.ok([...fresh.values()].every(step => step === BTC_STEP));
  assert.equal(recordingSteps(BTC, { 'binance:BTCUSDT': 10 }).get('binance:BTCUSDT'), 10);
  assert.equal(recordingSteps(EXTRA_COINS[0]!, {}).size, 0, 'gold takes its step from the price');
});

test('recorded BTC loads when the public service refuses, and its hours are left for that service to fill later', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ali-btc-')), now = HOUR + 30 * 60_000, id = 'binance:BTCUSDT';
  const w = new HourWriter(dir, 'BTC', 7, () => now), recorder = new DepthRecorder({ store: storesFor(w).columns, now: () => now, steps: recordingSteps(BTC, w.steps) });
  const side = (lo: number) => ({ lo: Float64Array.of(lo), hi: Float64Array.of(lo + 10), usd: Float64Array.of(5_000_000) });
  for (const minute of [1, 2, 3]) recorder.sample([{ instrumentId: id, timestamp: HOUR + minute * 60_000, bids: side(60_000), asks: side(60_040) } as never], HOUR + minute * 60_000);
  w.flush();
  const asked: string[] = [];
  const fetcher = async (url: string) => {
    asked.push(url);
    if (url.startsWith('https://public/')) return { ok: false, status: 403, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) };
    const b = fs.readFileSync(path.join(dir, 'v1', url.slice('http://own/'.length)));
    return { ok: true, status: 200, json: async () => JSON.parse(b.toString()) as unknown, arrayBuffer: async () => new Uint8Array(b).buffer };
  };
  const source = await chooseHistory(['https://public/btc', 'http://own/btc'], { fetcher });
  assert.equal(source?.url, 'http://own/btc');
  assert.equal(source.standIn, true);
  const got: number[] = [];
  const done = await importHistory({ url: source.url, latest: Promise.resolve(source.latest), held: heldOf([]), since: HOUR, now, fetcher, add: columns => { got.push(...columns.map(c => c.column.t)); return columns.length; } });
  assert.deepEqual(got, [HOUR + 60_000, HOUR + 120_000]);
  assert.deepEqual(done.steps, { [id]: BTC_STEP });
  // The public latest.json answers but its hour files do not: each such hour comes from the local recording, and is not marked read.
  const latest = await fetcher('http://own/btc/latest.json');
  for (const broken of ['403', 'network'] as const) {
    const half = async (url: string) => {
      if (url === 'https://public/btc/latest.json') return latest;
      if (url.startsWith('https://public/') && broken === 'network') throw new Error('network down');
      return fetcher(url);
    };
    const first = await chooseHistory(['https://public/btc', 'http://own/btc'], { fetcher: half });
    assert.deepEqual([first?.url, first?.standIn, first?.behind], ['https://public/btc', false, 'http://own/btc']);
    const filled = await importHistory({ url: first!.url, behind: first!.behind!, latest: Promise.resolve(first!.latest), held: heldOf([]), since: HOUR, now, fetcher: half, add: columns => columns.length });
    assert.deepEqual([filled.columns, filled.failed, filled.read.length], [2, 0, 0], broken);
  }
  const none = await chooseHistory(['https://public/btc'], { fetcher });
  assert.equal(none?.latest.error, 'latest.json: HTTP 403');
  assert.ok(asked.includes('https://public/btc/latest.json'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a backfill setting that is not a number keeps the default', () => {
  assert.deepEqual([undefined, '', 'abc', '1h', '0', '3', '99', '-2'].map(v => hoursFrom(v, 1, 24)), [1, 1, 1, 1, 0, 3, 24, 0]);
});
