import test from 'node:test';
import assert from 'node:assert/strict';
import { absorbedUsd } from '../src/shared/bar-flow.ts';
import { fetchOkxLiquidations, okxLiquidationUrl, okxUnderlying, parseOkxLiquidations } from '../src/shared/liquidation-backfill.ts';
import { fetchVisionAggTrades } from '../src/shared/binance-vision.ts';
import { BitgetLiquidations } from '../src/shared/venues.ts';
import { parseVisionAggTrades, parseVisionMetrics, visionDays, visionAggTradesUrl } from '../src/shared/binance-vision.ts';
import { barAbsorbed } from '../src/shared/bar-flow.ts';
import { LiquidationStream } from '../src/shared/liquidations.ts';
import { buildBinanceSubscription, normalizeBinanceTopDepth } from '../src/adapters/binance.mts';
import { binanceFuturesMirror, locationBlocked, locationBlockedError } from '../src/shared/venue-reach.ts';
import { historyAddresses, historyUrl } from '../src/app/history-url.ts';
import type { LiquidationEvent } from '../src/shared/liquidations.ts';

test('futures REST on fapi maps to the same path on www.binance.com', () => {
  assert.equal(binanceFuturesMirror('https://fapi.binance.com/fapi/v1/aggTrades?symbol=BTCUSDT&limit=1'), 'https://www.binance.com/fapi/v1/aggTrades?symbol=BTCUSDT&limit=1');
  assert.equal(binanceFuturesMirror('https://fapi.binance.com/futures/data/openInterestHist?symbol=BTCUSDT'), 'https://www.binance.com/futures/data/openInterestHist?symbol=BTCUSDT');
  assert.equal(binanceFuturesMirror('https://data-api.binance.vision/api/v3/aggTrades'), null);
});

test('absorbed dollars are the aggressive side, not the net delta', () => {
  // 10 coins traded, 2 bought by takers: sellers sold 8. Net delta is 6, which understates the selling the bids took.
  assert.equal(absorbedUsd('Sellers', 10, 2, 100), 800);
  assert.equal(absorbedUsd('Buyers', 10, 8, 100), 800);
  assert.equal(absorbedUsd('Sellers', 10, 10, 100), 0);
});

test('OKX liquidation history uses the live side, contract size and fill price', () => {
  assert.equal(okxUnderlying('BTC-USDT-SWAP'), 'BTC-USDT');
  assert.equal(okxLiquidationUrl('BTC-USDT', 1000), 'https://www.okx.com/api/v5/public/liquidation-orders?instType=SWAP&uly=BTC-USDT&state=filled&limit=100&after=1000');
  const rows = parseOkxLiquidations({
    code: '0',
    data: [{
      instId: 'BTC-USDT-SWAP',
      details: [
        { posSide: 'long', side: 'sell', sz: '2', bkPx: '50000', ts: '1700000000000' },
        { posSide: 'short', side: 'buy', sz: '1', bkPx: '51000', ts: '1700000001000' },
        { posSide: 'net', side: 'sell', sz: '1', bkPx: '49000', ts: '1700000002000' },
      ],
    }, { instId: 'ETH-USDT-SWAP', details: [{ posSide: 'long', sz: '9', bkPx: '1', ts: '1' }] }],
  }, 'BTC-USDT-SWAP', 'okx:BTC-USDT-SWAP', 0.01);
  assert.equal(rows?.length, 3);
  assert.deepEqual(rows?.[0], { instrumentId: 'okx:BTC-USDT-SWAP', t: 1_700_000_000_000, side: 'long', price: 50_000, amount: 0.02, notionalUsd: 1000, kind: 'fill' });
  assert.equal(rows?.[1]?.side, 'short');
  assert.equal(rows?.[1]?.amount, 0.01);
  assert.equal(rows?.[2]?.side, 'long');
  assert.equal(parseOkxLiquidations({ code: '1' }, 'BTC-USDT-SWAP', 'okx:BTC-USDT-SWAP', 0.01), null);
});

test('Bitget v3 liquidation amount is quote currency and buy means a long was closed', () => {
  const feed = new BitgetLiquidations();
  const got: LiquidationEvent[] = [];
  feed.onLiquidation = event => got.push(event);
  feed.onMessage(JSON.stringify({ action: 'update', arg: { instType: 'usdt-futures', topic: 'liquidation' }, data: [
    { symbol: 'BTCUSDT', side: 'buy', price: '50000', amount: '1000', ts: '1700000000000' },
    { symbol: 'ETHUSDT', side: 'sell', price: '3000', amount: '900', ts: '1700000000001' },
    { symbol: 'BTCUSDT', side: 'sell', price: '49000', amount: '490', ts: '1700000000002' },
  ] }));
  assert.equal(got.length, 2);
  assert.equal(got[0]?.side, 'long');
  assert.equal(got[0]?.notionalUsd, 1000);
  assert.equal(got[0]?.amount, 0.02);
  assert.equal(got[1]?.side, 'short');
});

test('vision daily files cover completed days only, and parse aggTrades and open interest', () => {
  const now = Date.UTC(2026, 11, 28, 12);
  assert.deepEqual(visionDays(Date.UTC(2026, 11, 26), Date.UTC(2026, 11, 28, 12), now), ['2026-12-26', '2026-12-27']);
  assert.equal(visionAggTradesUrl('BTCUSDT', '2026-12-27'), 'https://data.binance.vision/data/futures/um/daily/aggTrades/BTCUSDT/BTCUSDT-aggTrades-2026-12-27.zip');
  const trades = parseVisionAggTrades('agg_trade_id,price,quantity,first_trade_id,last_trade_id,transact_time,is_buyer_maker\n1,100,2,1,1,1000,true\n2,101,1,2,2,2000,false\n', 0, 1500);
  assert.equal(trades.length, 1);
  assert.equal(trades[0]?.side, 'sell');
  assert.equal(trades[0]?.notionalUsd, 200);
  const oi = parseVisionMetrics('create_time,symbol,sum_open_interest\n2026-12-27 03:05:00,BTCUSDT,10\n');
  assert.equal(oi[0]?.base, 10);
  assert.equal(oi[0]?.t, Date.parse('2026-12-27T03:05:00Z'));
});

test('a trend bar that closes with its takers is not absorption, and a bar that fails to follow is', () => {
  // Buyers lifted the close well off the open: the flow was followed.
  assert.equal(barAbsorbed(100, 110, 99, 108, 40), false);
  // Heavy buying, close back at the open: buyers absorbed.
  assert.equal(barAbsorbed(100, 110, 99, 100.5, 40), true);
  // Heavy selling, close above the open: sellers absorbed.
  assert.equal(barAbsorbed(100, 101, 90, 100.5, -40), true);
  // Heavy selling that closed lower followed the sellers.
  assert.equal(barAbsorbed(100, 101, 90, 92, -40), false);
});

test('a late liquidation keeps the draw price the history already chose', () => {
  const stream = new LiquidationStream(null, () => 1_700_000_000_000, 86_400_000, 100);
  stream.adopt([{ t: 1_700_000_000_000, id: 'bybit:BTCUSDT', side: 'long', price: 50_000, usd: 1_000, reported: 49_850, kind: 'bankruptcy' }]);
  const rows = stream.query(1_699_999_000_000, 1_700_000_100_000, 100);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.price, 50_000);
  assert.equal(rows[0]?.reported, 49_850);
});

test('Binance top-of-book subscription and COIN-M symbol check', () => {
  assert.equal(buildBinanceSubscription('depth20', { symbol: 'BTCUSDT' }).url, 'wss://fstream.binance.com/public/ws/btcusdt@depth20@100ms');
  assert.throws(() => normalizeBinanceTopDepth({ e: 'depthUpdate', E: 1, s: 'ETHUSD_PERP', u: 12, b: [['100', '2']], a: [['101', '1']] }, { symbol: 'BTCUSD_PERP', family: 'coinm', receivedAt: 1 }), /symbol mismatch/);
  assert.equal(locationBlocked(403, 'not eligible for this product'), false);
  assert.equal(locationBlockedError({ status: 403, message: 'HTTP 403', body: 'block access from your country' }), true);
});

test('OKX liquidation backfill pages on the raw page size, not on how many details survived the filter', async () => {
  const saved = globalThis.fetch;
  const pages: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input); pages.push(url);
    const after = new URL(url).searchParams.get('after');
    const data = after
      ? [{ instId: 'BTC-USDT-SWAP', details: [{ posSide: 'long', side: 'sell', sz: '1', bkPx: '49000', ts: '1700000000500' }] }]
      : Array.from({ length: 100 }, (_, i) => ({ instId: i === 0 ? 'BTC-USDT-SWAP' : 'ETH-USDT-SWAP', details: [{ posSide: 'long', side: 'sell', sz: '1', bkPx: '50000', ts: String(1_700_000_100_000 - i) }] }));
    return { ok: true, status: 200, json: async () => ({ code: '0', data }) } as unknown as Response;
  }) as typeof fetch;
  try {
    const rows = await fetchOkxLiquidations({ symbol: 'BTC-USDT-SWAP', instrumentId: 'okx:BTC-USDT-SWAP', contract: 0.01, since: 1_700_000_000_000, pages: 2 });
    assert.equal(pages.length, 2, 'a full page of mostly other contracts still asks for the older page');
    assert.ok(rows.some(row => row.t === 1_700_000_000_500));
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      if (calls > 1) throw new TypeError('network down');
      const data = Array.from({ length: 100 }, (_, i) => ({ instId: 'BTC-USDT-SWAP', details: [{ posSide: 'long', side: 'sell', sz: '1', bkPx: '50000', ts: String(1_700_000_100_000 - i) }] }));
      return { ok: true, status: 200, json: async () => ({ code: '0', data }) } as unknown as Response;
    }) as typeof fetch;
    const partial = await fetchOkxLiquidations({ symbol: 'BTC-USDT-SWAP', instrumentId: 'okx:BTC-USDT-SWAP', contract: 0.01, since: 1_700_000_000_000, pages: 2 });
    assert.equal(partial.length, 100, 'a later page that fails keeps the liquidations already read');
  } finally { globalThis.fetch = saved; }
});

test('a Vision day that fails with a server error is not treated as a missing day', async () => {
  const saved = globalThis.fetch;
  globalThis.fetch = (async () => ({ ok: false, status: 503 }) as Response) as typeof fetch;
  try {
    await assert.rejects(fetchVisionAggTrades('BTCUSDT', Date.UTC(2026, 0, 1), Date.UTC(2026, 0, 2), 1), /HTTP 503/);
  } finally { globalThis.fetch = saved; }
});

test('gold, NAS100 and EURUSD have no public history folder, and the Mac relay fills /ali-history when it is serving', () => {
  assert.equal(historyUrl('XAU', ''), '');
  assert.equal(historyUrl('NAS100', ''), '');
  assert.equal(historyUrl('EURUSD', ''), '');
  assert.equal(historyUrl('BTC', ''), 'https://history.hiverust.dev/v1/btc');
  const relay = 'http://127.0.0.1:5180', published = 'https://history.hiverust.dev/v1/btc', own = `${relay}/ali-history/v1/btc`;
  for (const coin of ['XAU', 'NAS100', 'EURUSD']) {
    assert.deepEqual(historyAddresses(coin, '', ''), []);
    assert.deepEqual(historyAddresses(coin, relay, ''), [`${relay}/ali-history/v1/${coin.toLowerCase()}`]);
    assert.deepEqual(historyAddresses(coin, `${relay}/`, ''), [`${relay}/ali-history/v1/${coin.toLowerCase()}`]);
    assert.deepEqual(historyAddresses(coin, relay, '?history=off'), []);
  }
  assert.deepEqual(historyAddresses('BTC', relay, ''), [published, own], 'the public service first, the own recording behind it');
  assert.deepEqual(historyAddresses('BTC', '', ''), [published]);
  assert.deepEqual(historyAddresses('BTC', relay, '?history=own'), [own]);
  assert.deepEqual(historyAddresses('BTC', relay, '?history=off'), []);
  assert.deepEqual(historyAddresses('HYPE', relay, ''), ['https://history.hiverust.dev/v1/hype']);
});
