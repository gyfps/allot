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

const cache: Record<string, { p: number; at: number; upd: number }> = {};
const TTL = 60_000;

/**
 * Live CoinGecko prices for a set of coin ids (keyless public API, called from the browser).
 * Prices are cached for a minute so editing a basket does not hit the rate limit.
 */
export async function livePrices(ids: string[]): Promise<Record<string, number>> {
  const now = Date.now();
  const need = [...new Set(ids)].filter((id) => !cache[id] || now - cache[id].at > TTL);
  for (let i = 0; i < need.length; i += 100) {
    const r = await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${need.slice(i, i + 100).join(',')}&vs_currencies=usd&include_last_updated_at=true`);
    if (!r.ok) throw new Error(`CoinGecko ${r.status}`);
    const j: Record<string, { usd?: number; last_updated_at?: number }> = await r.json();
    for (const [k, v] of Object.entries(j)) if (v.usd) cache[k] = { p: v.usd, at: now, upd: (v.last_updated_at ?? 0) * 1000 };
  }
  return Object.fromEntries(ids.filter((id) => cache[id]).map((id) => [id, cache[id].p]));
}

/** How old CoinGecko's newest price among these coins is, in ms (Infinity if none is known). */
export function priceAge(ids: string[], now = Date.now()): number {
  const t = Math.max(0, ...ids.map((id) => cache[id]?.upd ?? 0));
  return t ? now - t : Infinity;
}
