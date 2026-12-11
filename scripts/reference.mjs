// Same logic as web/src/lib/reference.ts (kept in sync; covered by web tests): the median of the
// issuers' per-share CoinGecko prices, ignoring markets more than 10% away from the rest.
const BAND = 0.10;
export function median(xs) {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null;
}
export function reference(points, anchor) {
  const ps = points.map((x) => x.p).filter((p) => p > 0 && Number.isFinite(p));
  const m0 = median(ps);
  if (m0 == null) return null;
  let near = ps.filter((p) => Math.abs(p / m0 - 1) < BAND);
  // Issuers disagree (one market is stale): CoinGecko's RWA aggregate for the stock decides.
  if (!near.length && anchor > 0) near = ps.filter((p) => Math.abs(p / anchor - 1) < BAND);
  return median(near);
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
