// Same logic as web/src/lib/reference.ts (kept in sync; covered by web tests).
const BAND = 0.10;
export function weightedMedian(xs) {
  const s = xs.filter((x) => Number.isFinite(x.v) && x.v > 0).sort((a, b) => a.v - b.v);
  if (!s.length) return null;
  const total = s.reduce((a, x) => a + Math.max(x.w || 0, 1), 0);
  let acc = 0;
  for (const x of s) { acc += Math.max(x.w || 0, 1); if (acc >= total / 2) return x.v; }
  return s[s.length - 1].v;
}
export function reference(points) {
  const pts = points.filter((x) => x.p > 0 && Number.isFinite(x.p));
  if (!pts.length) return null;
  const rough = weightedMedian(pts.map((x) => ({ v: x.p, w: x.w })));
  const near = pts.filter((x) => Math.abs(x.p / rough - 1) < BAND);
  return weightedMedian((near.length ? near : pts).map((x) => ({ v: x.p, w: x.w })));
}

// CoinGecko quotes some multiplier tokens per share and others per token (one token = `mult`
// shares). The hourly survey learns which, per token, by comparing CoinGecko's price with the
// mid of real Jupiter buy and sell fills; `units[mint] = [shareVotes, tokenVotes]`.
export const cgUnit = (votes) => (votes && votes[1] > votes[0] ? 'token' : 'share');
export const cgPerShare = (p, mult, unit) => (unit === 'token' ? p / (mult || 1) : p);
/** The vote one observation casts, or null when it cannot tell. midPerShare: Jupiter mid, per share. */
export function unitVote(p, mult, midPerShare) {
  if (!p || !midPerShare || Math.abs((mult || 1) - 1) < 0.002) return null;
  const asShare = Math.abs(p / midPerShare - 1), asToken = Math.abs(p / mult / midPerShare - 1);
  if (Math.abs(asShare - asToken) < 0.002) return null;
  return asToken < asShare ? 'token' : 'share';
}
