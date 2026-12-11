// The per-share reference price for a stock: the volume-weighted median of its issuers' CoinGecko
// prices, ignoring markets more than 10% away from the rest (stale or broken).
//
// CoinGecko quotes these tokens per share (the wallet's UI amount, multiplier applied); we checked
// this against Jupiter fills across issuers: per-share fills agree with each other and with
// CoinGecko, per-raw-token fills are off by the multiplier.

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
