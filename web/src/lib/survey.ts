// What the hourly survey (scripts/collect.mjs) saw in its latest run, for the "Hourly check" panel.

import type { Premiums, Universe } from './types';
import { session } from './session';

const q = (xs: number[], p: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};

export interface SurveySummary {
  at: number;               // unix seconds of the latest run
  tokens: number;           // tokens quoted in it
  buyMedian: number | null; // bps over CoinGecko for a $100 buy
  sellMedian: number | null;
  gapStocks: number;        // stocks with two or more issuers quoted
  gapMedian: number | null; // bps between the dearest and the cheapest issuer
  gapP75: number | null;
  widest: { t: string; gap: number; cheap: string; dear: string } | null;
  perToken: number;         // multiplier tokens CoinGecko quotes per token
  multTokens: number;       // multiplier tokens with a learned unit
  openMedian: number | null;   // across all runs: $100 buy premium while the US market is open
  closedMedian: number | null; // ... and while it is closed
  runs: number;
  openRuns: number;
  closedRuns: number;
}

export function summarizeSurvey(U: Universe | null, P: Premiums | null): SurveySummary | null {
  if (!U || !P) return null;
  const series = Object.entries(P.series);
  const at = Math.max(0, ...series.map(([, s]) => s.at(-1)?.[0] ?? 0));
  if (!at) return null;
  const latest = (mint: string) => {
    const p = P.series[mint]?.at(-1);
    return p && p[0] >= at - 1800 ? p : null;
  };
  const buys: number[] = [], sells: number[] = [], gaps: number[] = [];
  let widest: SurveySummary['widest'] = null;
  for (const s of U.stocks) {
    const opts: { issuer: string; b: number }[] = [];
    for (const k of s.tokens) {
      const p = latest(k.mint);
      if (!p) continue;
      if (p[1] != null) { buys.push(p[1]); opts.push({ issuer: k.issuer, b: p[1] }); }
      if (p[2] != null) sells.push(p[2]);
    }
    // Only real choices: options within 5% of fair (a broken market is not a choice anyone makes).
    const real = opts.filter((o) => Math.abs(o.b) < 500).sort((a, b) => a.b - b.b);
    if (real.length >= 2) {
      const gap = real.at(-1)!.b - real[0].b;
      gaps.push(gap);
      const liquid = s.tokens.some((k) => (k.v24 ?? 0) > 1e6);
      if (liquid && (!widest || gap > widest.gap)) widest = { t: s.t, gap, cheap: real[0].issuer, dear: real.at(-1)!.issuer };
    }
  }
  const open: number[] = [], closed: number[] = [];
  const runs = new Set<number>(), openRuns = new Set<number>(), closedRuns = new Set<number>();
  for (const [, s] of series) for (const [t, b] of s) {
    const run = Math.round(t / 1800);
    const isOpen = session(new Date(t * 1000)) === 'open';
    runs.add(run); (isOpen ? openRuns : closedRuns).add(run);
    if (b == null || Math.abs(b) >= 500) continue;
    (isOpen ? open : closed).push(b);
  }
  // A comparison needs a few runs on each side, not one run near the close.
  const enough = openRuns.size >= 3 && closedRuns.size >= 3;
  const units = Object.values(P.units ?? {});
  return {
    at, tokens: buys.length, buyMedian: q(buys, 0.5), sellMedian: q(sells, 0.5),
    gapStocks: gaps.length, gapMedian: q(gaps, 0.5), gapP75: q(gaps, 0.75), widest,
    perToken: units.filter(([s, t]) => t > s).length, multTokens: units.length,
    openMedian: enough ? q(open, 0.5) : null, closedMedian: enough ? q(closed, 0.5) : null,
    runs: runs.size, openRuns: openRuns.size, closedRuns: closedRuns.size,
  };
}
