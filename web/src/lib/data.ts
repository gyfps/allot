import type { History, Premiums, Universe } from './types';

// The data job commits here every hour; raw GitHub serves it with CORS and a short cache.
export const DATA = 'https://raw.githubusercontent.com/gyfps/allot/main/data';

async function load<T>(name: string): Promise<T> {
  const r = await fetch(`${DATA}/${name}?t=${Math.floor(Date.now() / 300_000)}`);
  if (!r.ok) throw new Error(`${name}: ${r.status}`);
  return r.json();
}

export const loadUniverse = () => load<Universe>('universe.json');
export const loadPremiums = () => load<Premiums>('premiums.json');
export const loadHistory = () => load<History>('history.json');

/** Live CoinGecko prices for a set of coin ids (keyless public API, called from the browser). */
export async function livePrices(ids: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (let i = 0; i < ids.length; i += 100) {
    const r = await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${ids.slice(i, i + 100).join(',')}&vs_currencies=usd`);
    if (!r.ok) throw new Error(`CoinGecko ${r.status}`);
    const j: Record<string, { usd?: number }> = await r.json();
    for (const [k, v] of Object.entries(j)) if (v.usd) out[k] = v.usd;
  }
  return out;
}
