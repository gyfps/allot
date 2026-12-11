// The per-share reference price for a stock: the volume-weighted median of its issuers' CoinGecko
// prices, ignoring markets more than 10% away from the rest (stale or broken).
//
// Prices must be per share first: see cgPerShare below.

export interface PricePoint { p: number; w: number; mult?: number }

const BAND = 0.10;

export function weightedMedian(xs: { v: number; w: number }[]): number | null {
  const s = xs.filter((x) => Number.isFinite(x.v) && x.v > 0).sort((a, b) => a.v - b.v);
  if (!s.length) return null;
  const total = s.reduce((a, x) => a + Math.max(x.w, 1), 0);
  let acc = 0;
  for (const x of s) {
    acc += Math.max(x.w, 1);
    if (acc >= total / 2) return x.v;
  }
  return s[s.length - 1].v;
}

export function reference(points: PricePoint[]): number | null {
  const pts = points.filter((x) => x.p > 0 && Number.isFinite(x.p));
  if (!pts.length) return null;
  const rough = weightedMedian(pts.map((x) => ({ v: x.p, w: x.w })))!;
  const near = pts.filter((x) => Math.abs(x.p / rough - 1) < BAND);
  return weightedMedian((near.length ? near : pts).map((x) => ({ v: x.p, w: x.w })));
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
