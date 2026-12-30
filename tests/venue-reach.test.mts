import test from 'node:test';
import assert from 'node:assert/strict';
import { binanceFuturesMirror, binanceSpotStream, binanceTopDepthUrl, binanceTopLevels, bybitCappedFrame, bybitCappedTopic, locationBlocked, locationBlockedError } from '../src/shared/venue-reach.ts';

test('a restricted-location answer is a location block and a bare 403 is not', () => {
  assert.equal(locationBlocked(451, ''), true);
  assert.equal(locationBlocked(403, 'The Amazon CloudFront distribution is configured to block access from your country'), true);
  assert.equal(locationBlocked(403, 'Service unavailable from a restricted location'), true);
  assert.equal(locationBlocked(403, ''), false);
  assert.equal(locationBlocked(404, 'not found'), false);
  assert.equal(locationBlockedError({ status: 451, message: 'HTTP 451' }), true);
  assert.equal(locationBlockedError(new Error('snapshot HTTP 500')), false);
});

test('spot market-data streams and the futures top book use the hosts that answer from a restricted region', () => {
  assert.equal(binanceSpotStream('btcusdt@aggTrade'), 'wss://data-stream.binance.vision/ws/btcusdt@aggTrade');
  assert.equal(binanceTopDepthUrl('BTCUSDT'), 'wss://fstream.binance.com/public/ws/btcusdt@depth20@100ms');
  assert.equal(bybitCappedTopic('linear', 'BTCUSDT'), 'orderbook.1000.BTCUSDT');
  assert.equal(bybitCappedTopic('spot', 'BTCUSDT'), 'orderbook.200.BTCUSDT');
  assert.equal(binanceFuturesMirror('https://fapi.binance.com/fapi/v1/depth?symbol=BTCUSDT&limit=1000'), 'https://www.binance.com/fapi/v1/depth?symbol=BTCUSDT&limit=1000');
  assert.equal(binanceFuturesMirror('https://fapi.binance.com/futures/data/openInterestHist?symbol=BTCUSDT'), 'https://www.binance.com/futures/data/openInterestHist?symbol=BTCUSDT');
  assert.equal(binanceFuturesMirror('https://fapi.binance.com/not-a-measured-route'), null);
});

test('a Binance depth20 frame replaces the book and a Bybit capped frame keeps its update id', () => {
  const top = binanceTopLevels({ e: 'depthUpdate', b: [['48796.50', '4.077'], ['48796.40', '0']], a: [['48796.60', '1.2']] });
  assert.deepEqual(top?.bids[0], [48796.5, 4.077]);
  assert.equal(top?.bids[1]?.[1], 0);
  assert.equal(binanceTopLevels({ e: 'aggTrade' }), null);
  const snap = bybitCappedFrame({ topic: 'orderbook.1000.BTCUSDT', type: 'snapshot', data: { s: 'BTCUSDT', u: 10, b: [['100', '1']], a: [['101', '2']] } }, 'BTCUSDT');
  assert.equal(snap?.type, 'snapshot');
  assert.equal(snap?.u, 10);
  assert.equal(bybitCappedFrame({ topic: 'orderbook.full.BTCUSDT', type: 'delta', data: { s: 'BTCUSDT', u: 11, b: [], a: [] } }, 'BTCUSDT'), null);
  const gap = bybitCappedFrame({ topic: 'orderbook.200.BTCUSDT', type: 'delta', data: { s: 'BTCUSDT', u: 4, b: [['100', '0']], a: [] } }, 'BTCUSDT');
  assert.equal(gap?.type, 'delta');
  assert.equal(gap?.u, 4);
});
