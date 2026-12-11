// CoinGecko's RWA (real-world asset) markets: one aggregated tokenized price per stock, across
// every issuer and chain. Keyed by ticker.
import { CG, get, sleep } from './lib.mjs';

export async function rwaPrices() {
  const out = {};
  for (let page = 1; page <= 8; page++) {
    let rows;
    try { rows = await get(`${CG}/rwas/markets?vs_currency=usd&per_page=250&page=${page}`); }
    catch (e) { console.warn('  rwas/markets', e.message); break; }
    for (const r of rows) {
      const t = r.symbol?.toUpperCase(), p = r.tokenized_market_data?.current_price;
      if (t && p > 0 && !out[t]) out[t] = { id: r.id, p, name: r.name, type: r.asset_type };
    }
    if (rows.length < 250) break;
    await sleep(1500);
  }
  console.log(`${Object.keys(out).length} RWA prices`);
  return out;
}
