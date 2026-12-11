// Pure basket math: presets, weights, choosing the issuer for each leg, and rebalancing.
// Everything here is unit-tested (basket.test.ts); the UI only renders its results.

import type { Stock, Token } from './types';

export interface Preset {
  key: string;
  name: string;
  blurb: string;
  tickers: string[];
}

export const PRESETS: Preset[] = [
  { key: 'mag7', name: 'Magnificent 7', blurb: 'The seven mega-cap tech names', tickers: ['AAPL', 'MSFT', 'NVDA', 'GOOGL', 'AMZN', 'META', 'TSLA'] },
  { key: 'chips', name: 'Chips', blurb: 'Semiconductor makers and designers', tickers: ['NVDA', 'AMD', 'AVGO', 'TSM', 'INTC', 'MU', 'QCOM', 'ARM'] },
  { key: 'core', name: 'Index core', blurb: 'Broad US index funds', tickers: ['SPY', 'QQQ', 'VTI', 'IWM'] },
  { key: 'income', name: 'Dividend payers', blurb: 'Consumer staples, energy and pharma', tickers: ['KO', 'PEP', 'PG', 'JNJ', 'XOM', 'CVX', 'ABBV', 'MCD'] },
  { key: 'crypto', name: 'Crypto economy', blurb: 'Listed companies built on crypto', tickers: ['COIN', 'MSTR', 'HOOD', 'CRCL', 'MARA'] },
];

/** A basket: tickers with target weights that sum to 1. */
export type Weights = Record<string, number>;

export function equalWeights(tickers: string[]): Weights {
  const w: Weights = {};
  for (const t of tickers) w[t] = 1 / tickers.length;
  return w;
}

/** Scales positive weights so they sum to 1; drops zero and negative ones. */
export function normalize(w: Weights): Weights {
  const pos = Object.entries(w).filter(([, v]) => v > 0);
  const sum = pos.reduce((s, [, v]) => s + v, 0);
  return sum > 0 ? Object.fromEntries(pos.map(([k, v]) => [k, v / sum])) : {};
}

/** Splits `usd` across the basket. Cents are rounded down per leg so the legs never add up to more than `usd`. */
export function splitAmount(usd: number, w: Weights): Record<string, number> {
  const n = normalize(w);
  return Object.fromEntries(Object.entries(n).map(([t, v]) => [t, Math.floor(usd * v * 100) / 100]));
}

/** Tokens of a stock that can be traded: they have a Solana pool. */
/** Ondo's tokens have no AMM pool; market makers quote them through Jupiter's RFQ (JupiterZ). */
export const rfqOnly = (k: Token) => k.issuer === 'Ondo';
/** Mints that start new accounts frozen (issuer-approved wallets) or are paused cannot be bought. */
export const canTrade = (k: Token) => !k.blocked && ((!!k.pool && (k.liq ?? 0) > 0) || (rfqOnly(k) && (k.v24 ?? 0) > 0));
export const tradable = (s: Stock) => s.tokens.filter(canTrade);

/** Shares bought for `raw` on-chain units of a token, honouring its scaled-UI multiplier. */
export const shares = (raw: bigint | number, k: Pick<Token, 'dec' | 'mult'>) => (Number(raw) / 10 ** k.dec) * (k.mult || 1);

/** On-chain units for a number of shares (inverse of `shares`), rounded down. */
export const rawFor = (sh: number, k: Pick<Token, 'dec' | 'mult'>) => BigInt(Math.floor((sh / (k.mult || 1)) * 10 ** k.dec));

/** Premium (positive) or discount (negative) of a price against a reference, in basis points. */
export const bps = (price: number, ref: number) => (price / ref - 1) * 10_000;

/**
 * A priced option for one leg: one issuer's token, quoted for the leg's amount.
 * `price` is what one share really costs through the route, fees and impact included.
 */
export interface LegQuote {
  token: Token;
  usdIn: number;          // dollars spent (input amount valued at its CoinGecko price)
  shares: number;         // shares received
  price: number;          // usdIn / shares
  impactPct: number;      // the route's own price-impact estimate, %
  premiumBps: number | null; // vs the stock's CoinGecko reference
}

export function priceQuote(token: Token, usdIn: number, outRaw: bigint | number, impactPct: number, ref: number | null): LegQuote {
  const sh = shares(outRaw, token);
  const price = sh > 0 ? usdIn / sh : Infinity;
  return { token, usdIn, shares: sh, price, impactPct, premiumBps: ref && isFinite(price) ? bps(price, ref) : null };
}

/** The cheapest option per share; ties (within 1 bp) go to the deeper pool. */
export function bestQuote(qs: LegQuote[]): LegQuote | null {
  const ok = qs.filter((q) => q.shares > 0 && isFinite(q.price));
  if (!ok.length) return null;
  return ok.reduce((b, q) => {
    const d = (q.price / b.price - 1) * 10_000;
    if (d < -1) return q;
    if (d <= 1 && (q.token.liq ?? 0) > (b.token.liq ?? 0)) return q;
    return b;
  });
}

/** Guard rules applied to every leg before it can be bought. */
export interface Guard {
  maxPremiumBps: number;  // above this the leg is held back
  maxImpactPct: number;   // above this the leg is held back
}

export const DEFAULT_GUARD: Guard = { maxPremiumBps: 150, maxImpactPct: 1 };

export type Verdict = { ok: true } | { ok: false; why: string };

export function check(q: LegQuote, g: Guard): Verdict {
  if (q.premiumBps != null && q.premiumBps > g.maxPremiumBps)
    return { ok: false, why: `costs ${(q.premiumBps / 100).toFixed(2)}% over CoinGecko's price (limit ${(g.maxPremiumBps / 100).toFixed(2)}%)` };
  if (q.impactPct > g.maxImpactPct) {
    const liq = q.token.liq ?? 0;
    const fits = liq > 0 ? `; its ${q.token.sym} pool takes about $${Math.floor(sizeForImpact(liq, g.maxImpactPct)).toLocaleString('en-US')} within the limit` : '';
    return { ok: false, why: `moves the pool ${q.impactPct.toFixed(2)}% (limit ${g.maxImpactPct.toFixed(2)}%)${fits}` };
  }
  return { ok: true };
}

/**
 * The largest buy a pool takes before moving its price by `impactPct`, from its reserve.
 * A constant-product pool holding R dollars has Q = R/2 on the quote side; buying s dollars
 * moves the price by (1 + s/Q)² − 1, so s = Q·(√(1+i) − 1). Concentrated-liquidity pools are
 * deeper near the price, so this is conservative; the live quote has the last word.
 */
export function sizeForImpact(reserveUsd: number, impactPct: number): number {
  return (reserveUsd / 2) * (Math.sqrt(1 + impactPct / 100) - 1);
}

/** Basket cost summary: dollar-weighted premium and the dollars it represents. */
export function summarize(legs: { q: LegQuote; ok: boolean }[]) {
  const buy = legs.filter((l) => l.ok);
  const usd = buy.reduce((s, l) => s + l.q.usdIn, 0);
  const fair = buy.reduce((s, l) => s + (l.q.premiumBps == null ? l.q.usdIn : l.q.usdIn / (1 + l.q.premiumBps / 10_000)), 0);
  return { usd, fairUsd: fair, costUsd: usd - fair, costBps: usd > 0 ? ((usd - fair) / usd) * 10_000 : 0 };
}

// ── Rebalancing ────────────────────────────────────────────────────────────────

export interface Holding {
  t: string;        // ticker
  usd: number;      // current value at the CoinGecko reference
}

export interface Trade {
  t: string;
  side: 'buy' | 'sell';
  usd: number;
}

/**
 * Trades that bring holdings to the target weights. Positions within `band` (absolute weight,
 * e.g. 0.02 = 2 points) of target are left alone, and trades under `minUsd` are skipped,
 * so the plan does not churn fees on noise. `cashUsd` is added to the pot (new money).
 */
export function rebalance(h: Holding[], target: Weights, cashUsd = 0, band = 0.02, minUsd = 5): Trade[] {
  const w = normalize(target);
  const total = h.reduce((s, x) => s + x.usd, 0) + cashUsd;
  if (total <= 0) return [];
  const cur: Record<string, number> = {};
  for (const x of h) cur[x.t] = (cur[x.t] ?? 0) + x.usd;
  const tickers = new Set([...Object.keys(cur), ...Object.keys(w)]);
  const trades: Trade[] = [];
  for (const t of tickers) {
    const want = (w[t] ?? 0) * total;
    const have = cur[t] ?? 0;
    const diff = want - have;
    if (Math.abs(diff) / total < band && w[t] !== undefined && have > 0) continue;
    if (Math.abs(diff) < minUsd) continue;
    trades.push({ t, side: diff > 0 ? 'buy' : 'sell', usd: Math.round(Math.abs(diff) * 100) / 100 });
  }
  // Positions left alone inside the band mean sells and buys need not match: buy only with what the
  // sells raise plus the new cash, scaled down evenly.
  const budget = trades.filter((x) => x.side === 'sell').reduce((s, x) => s + x.usd, 0) + cashUsd;
  const want = trades.filter((x) => x.side === 'buy').reduce((s, x) => s + x.usd, 0);
  const k = want > budget ? budget / want : 1;
  const out = trades
    .map((x) => (x.side === 'buy' ? { ...x, usd: Math.floor(x.usd * k * 100) / 100 } : x))
    .filter((x) => x.usd >= minUsd);
  // Sell first: the proceeds fund the buys.
  return out.sort((a, b) => (a.side === b.side ? b.usd - a.usd : a.side === 'sell' ? -1 : 1));
}

/** Weight drift of each holding against target, in percentage points. */
export function drift(h: Holding[], target: Weights): Record<string, number> {
  const w = normalize(target);
  const total = h.reduce((s, x) => s + x.usd, 0);
  const out: Record<string, number> = {};
  if (total <= 0) return out;
  for (const t of new Set([...h.map((x) => x.t), ...Object.keys(w)])) {
    const have = h.filter((x) => x.t === t).reduce((s, x) => s + x.usd, 0) / total;
    out[t] = (have - (w[t] ?? 0)) * 100;
  }
  return out;
}

// ── Backtest ───────────────────────────────────────────────────────────────────

export interface BacktestPoint { t: number; value: number }

/**
 * Buy-and-hold of `usd` split by `w` on the first day every leg has a price, marked daily.
 * Returns the curve and the start date actually used (the latest first-price among the legs).
 */
/**
 * Removes short bad prints from a daily series (thin weekend or holiday markets on CoinGecko):
 * closes far off the median of their week, and runs of up to 3 closes that sit more than 25% away
 * from the closes on both sides while those two agree within 15%. A real move that holds stays.
 */
export function despike(xs: [number, number][]): [number, number][] {
  // First pass: a close more than 20% off the median of the 7 days around it (bad prints that flip
  // up and down) takes that median.
  const med = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
  const out = xs.map((x, i) => {
    const win = xs.slice(Math.max(0, i - 3), i + 4).map((y) => y[1]);
    const m = med(win);
    return [x[0], win.length >= 5 && Math.abs(x[1] / m - 1) > 0.2 ? m : x[1]] as [number, number];
  });
  // Second pass: runs of up to 3 bad closes.
  for (let i = 1; i < out.length - 1; i++) {
    const a = out[i - 1][1];
    for (let k = 1; k <= 3 && i + k < out.length; k++) {
      const c = out[i + k][1];
      if (Math.abs(c / a - 1) >= 0.15) continue;
      const run = out.slice(i, i + k).map((x) => x[1]);
      if (!run.every((b) => Math.abs(b / a - 1) > 0.25 && Math.abs(b / c - 1) > 0.25)) continue;
      for (let m = 0; m < k; m++) out[i + m][1] = a + ((c - a) * (m + 1)) / (k + 1);
      break;
    }
  }
  return out;
}

export function backtest(raw: Record<string, [number, number][]>, w: Weights, usd: number, from = 0) {
  const closes = Object.fromEntries(Object.entries(raw).map(([t, xs]) => [t, despike(xs)]));
  const n = normalize(w);
  const legs = Object.keys(n).filter((t) => closes[t]?.length);
  if (!legs.length) return { start: null as number | null, points: [] as BacktestPoint[], missing: Object.keys(n) };
  const maps = Object.fromEntries(legs.map((t) => [t, new Map(closes[t])]));
  const start = Math.max(from, ...legs.map((t) => closes[t][0][0]));
  const days = [...new Set(legs.flatMap((t) => closes[t].map((c) => c[0])))].filter((d) => d >= start).sort((a, b) => a - b);
  const units: Record<string, number> = {};
  const last: Record<string, number> = {};
  for (const t of legs) {
    const p0 = maps[t].get(start) ?? closes[t].find((c) => c[0] >= start)?.[1];
    if (!p0) continue;
    units[t] = (usd * (n[t] / legs.reduce((s, x) => s + n[x], 0))) / p0;
    last[t] = p0;
  }
  const points = days.map((d) => {
    let v = 0;
    for (const t of Object.keys(units)) {
      const p = maps[t].get(d);
      if (p) last[t] = p;
      v += units[t] * last[t];
    }
    return { t: d, value: v };
  });
  return { start, points, missing: Object.keys(n).filter((t) => !legs.includes(t)) };
}

/** Largest peak-to-trough fall of a curve, as a fraction (0.12 = −12%). */
export function maxDrawdown(points: BacktestPoint[]): number {
  let peak = -Infinity, dd = 0;
  for (const p of points) {
    peak = Math.max(peak, p.value);
    if (peak > 0) dd = Math.max(dd, 1 - p.value / peak);
  }
  return dd;
}
