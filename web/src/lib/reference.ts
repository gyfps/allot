// The per-share reference price for a stock: the median of its issuers' per-share CoinGecko
// prices, ignoring markets more than 10% away from the rest (stale or broken). Not volume-weighted:
// CoinGecko's volume for some issuers counts other chains and mint/redeem flow, and weighting by it
// let one issuer's price stand for the stock.
//
// Prices must be per share first: see cgPerShare below.

export interface PricePoint { p: number; w: number; mult?: number }

const BAND = 0.10;

export function median(xs: number[]): number | null {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null;
}

export function reference(points: PricePoint[], anchor?: number | null): number | null {
  const ps = points.map((x) => x.p).filter((p) => p > 0 && Number.isFinite(p));
  const m0 = median(ps);
  if (m0 == null) return null;
  let near = ps.filter((p) => Math.abs(p / m0 - 1) < BAND);
  // Issuers disagree (one market is stale): CoinGecko's RWA aggregate for the stock decides.
  if (!near.length && anchor && anchor > 0) near = ps.filter((p) => Math.abs(p / anchor - 1) < BAND);
  return median(near);
}

/**
 * CoinGecko quotes some multiplier tokens per share and others per token (one token = `mult`
 * shares). The hourly survey learns which by comparing CoinGecko with the mid of real Jupiter
 * fills, and marks the per-token ones `cgUnit: 'token'` in the universe.
 */
export const cgPerShare = (p: number, mult: number, unit?: 'token' | 'share'): number => (unit === 'token' ? p / (mult || 1) : p);

/** The vote one observation casts, or null when it cannot tell. Same rule as scripts/reference.mjs. */
export function unitVote(p: number, mult: number, midPerShare: number): 'token' | 'share' | null {
  if (!p || !midPerShare || Math.abs((mult || 1) - 1) < 0.002) return null;
  const asShare = Math.abs(p / midPerShare - 1), asToken = Math.abs(p / mult / midPerShare - 1);
  if (Math.abs(asShare - asToken) < 0.002) return null;
  return asToken < asShare ? 'token' : 'share';
}
