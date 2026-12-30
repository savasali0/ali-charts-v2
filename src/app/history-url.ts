/**
 * Where the recorded history is read (hlm-history on hiverust behind a Cloudflare tunnel, 2026-11-02): the address of the coin's folder, with
 * `latest.json` and one file per hour under it. Empty means no service: the page records what it sees from the moment it opens, as it always
 * did.
 */
export const HISTORY_BASE = 'https://history.hiverust.dev/v1';

/**
 * The coins the service records (its folders are named by them, in lower case): BTC with its books and trade side, the others their trade
 * side only (flow, liquidations, open interest, large trades). The same list as hlm-history's `alt_coins` (config/hlm-history.production.json),
 * the twenty most traded after BTC when it was set (2026-11-02).
 */
export const RECORDED_COINS: readonly string[] = ['BTC', 'ETH', 'SOL', 'ZEC', 'HYPE', 'PEPE', 'XRP', 'NEAR', 'TRUMP', 'XPL', 'LIT', 'UNI', 'DOGE', 'BNB', 'PUMP', 'AAVE', 'ENA', 'LINK', 'WLD', 'TRX', 'SUI'];
/**
 * Whether the public address serves the other coins' folders: the tunnel's route passes every coin's folder since 2026-11-02
 * (hlm-history docs/DEPLOY.md). `false` sends the other coins back to a local stand-in only.
 */
export const OTHER_COINS_SERVED = true;
const RECORDED = new Set(RECORDED_COINS);

/**
 * The history address for a coin in use, or '' when there is none: a local service may stand in while testing (`?history=http://127.0.0.1:8791/v1`,
 * or one coin's folder there, `.../v1/btc`, which names the same service), and `?history=off` turns it off.
 */
/** Coins the public history service does not keep. The Mac recorder serves them at `/ali-history/v1/<coin>/`. */
export const ALI_HISTORY_COINS: readonly string[] = ['XAU', 'NAS100', 'EURUSD'];

export function historyUrl(coin: string, search: string = typeof location === 'undefined' ? '' : location.search): string {
  if (ALI_HISTORY_COINS.includes(coin)) {
    // Empty here: the page fills `/ali-history` only when the Mac relay is serving it. A plain file host has no such folder.
    return '';
  }
  if (!RECORDED.has(coin)) return '';
  const folder = `/${coin.toLowerCase()}`;
  const asked = new URLSearchParams(search).get('history');
  if (asked === 'off') return '';
  if (asked) {
    try {
      const url = new URL(asked);
      if ((url.protocol === 'http:' || url.protocol === 'https:') && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')) return url.href.replace(/\/+$/, '').replace(/(\/v1)\/[^/]+$/, '$1') + folder;
    } catch { /* not a URL: the configured address stands */ }
  }
  // No service configured (HISTORY_BASE ''), or one that does not serve this coin yet: off, unless a local one stands in above.
  return HISTORY_BASE && (coin === 'BTC' || OTHER_COINS_SERVED) ? HISTORY_BASE + folder : '';
}

/** The history folder the page asks the worker to read: the public service, or the Mac relay for gold, NAS100 and EURUSD. */
export function historyAddress(coin: string, relay: string, search: string = typeof location === 'undefined' ? '' : location.search): string {
  const published = historyUrl(coin, search);
  if (published) return published;
  // The Mac relay keeps gold, NAS100 and EURUSD only. `?history=off` turns every history folder off.
  if (!relay || !ALI_HISTORY_COINS.includes(coin) || new URLSearchParams(search).get('history') === 'off') return '';
  return `${relay.replace(/\/+$/, '')}/ali-history/v1/${coin.toLowerCase()}`;
}
