// What the hourly survey says about when buying is cheap: the median buy premium of a token while
// the US market is open, against while it is closed.

import type { Premiums } from './types';
import { session } from './session';

export interface SessionCost {
  open: number | null;    // median buy premium, bps, regular session
  closed: number | null;  // median buy premium, bps, all other hours
  nOpen: number;
  nClosed: number;
  last: number | null;    // most recent survey point, bps
  lastAt: number | null;
}

const med = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export function sessionCost(p: Premiums | null, mint: string, days = 30): SessionCost {
  const pts = (p?.series[mint] ?? []).filter(([t, b]) => b != null && t > Date.now() / 1000 - days * 86_400);
  const open: number[] = [], closed: number[] = [];
  for (const [t, b] of pts) (session(new Date(t * 1000)) === 'open' ? open : closed).push(b as number);
  const last = pts.at(-1);
  return { open: med(open), closed: med(closed), nOpen: open.length, nClosed: closed.length, last: last?.[1] ?? null, lastAt: last?.[0] ?? null };
}

/** Dollar-weighted basket view of the same: what the basket's buys cost open vs closed. */
export function basketSessionCost(p: Premiums | null, legs: { mint: string; usd: number }[]) {
  let wo = 0, so = 0, wc = 0, sc = 0, n = 0;
  for (const l of legs) {
    const c = sessionCost(p, l.mint);
    // A token needs three hourly runs on each side before its comparison counts.
    if (c.nOpen < 3 || c.nClosed < 3) continue;
    so += c.open! * l.usd; wo += l.usd;
    sc += c.closed! * l.usd; wc += l.usd;
    n += c.nOpen + c.nClosed;
  }
  return { open: wo ? so / wo : null, closed: wc ? sc / wc : null, points: n };
}
