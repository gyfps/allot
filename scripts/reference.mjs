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
