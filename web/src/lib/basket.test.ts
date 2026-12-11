import { describe, expect, it } from 'vitest';
import {
  backtest, bestQuote, bps, check, DEFAULT_GUARD, drift, equalWeights, maxDrawdown, normalize, priceQuote,
  rawFor, rebalance, shares, sizeForImpact, splitAmount, summarize,
} from './basket';
import type { Token } from './types';
import { nextOpen, session } from './session';

const tok = (o: Partial<Token> = {}): Token => ({
  id: 'x', issuer: 'xStocks', sym: 'AAPLx', mint: 'M', dec: 8, mult: 1, p: 200, v24: 1e6, liq: 1e6, pool: 'P', dex: 'raydium', ...o,
});

describe('weights', () => {
  it('equal weights sum to one', () => {
    const w = equalWeights(['A', 'B', 'C']);
    expect(Object.values(w).reduce((a, b) => a + b, 0)).toBeCloseTo(1);
  });
  it('normalize drops zeros and rescales', () => {
    expect(normalize({ A: 2, B: 0, C: 2 })).toEqual({ A: 0.5, C: 0.5 });
  });
  it('split never spends more than the amount', () => {
    const s = splitAmount(100, equalWeights(['A', 'B', 'C']));
    expect(Object.values(s).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(100);
    expect(s.A).toBe(33.33);
  });
});

describe('shares and the scaled-UI multiplier', () => {
  it('counts shares from raw units', () => {
    expect(shares(150_000_000n, tok())).toBeCloseTo(1.5);
  });
  it('applies the multiplier: one unit can be more than one share', () => {
    // An xStock after a 2-for-1 split: 1 unit on-chain shows as 2 shares.
    expect(shares(100_000_000n, tok({ mult: 2 }))).toBeCloseTo(2);
    expect(rawFor(2, tok({ mult: 2 }))).toBe(100_000_000n);
  });
  it('a quote ignoring the multiplier would look like a 50% discount', () => {
    const right = priceQuote(tok({ mult: 2 }), 400, 100_000_000n, 0.1, 200);
    expect(right.premiumBps).toBeCloseTo(0);
    const wrong = priceQuote(tok({ mult: 1 }), 400, 100_000_000n, 0.1, 200);
    expect(wrong.premiumBps).toBeCloseTo(10_000);
  });
});

describe('choosing the issuer', () => {
  it('takes the cheapest price per share', () => {
    const a = priceQuote(tok({ issuer: 'xStocks' }), 100, 49_000_000n, 0.1, 200);  // 0.49 sh -> $204.08
    const b = priceQuote(tok({ issuer: 'Ondo', dec: 9 }), 100, 499_000_000n, 0.1, 200); // 0.499 sh -> $200.40
    expect(bestQuote([a, b])!.token.issuer).toBe('Ondo');
  });
  it('breaks a tie with the deeper pool', () => {
    const a = priceQuote(tok({ issuer: 'xStocks', liq: 5e6 }), 100, 50_000_000n, 0.1, 200);
    const b = priceQuote(tok({ issuer: 'Backpack', liq: 1e5 }), 100, 50_000_001n, 0.1, 200);
    expect(bestQuote([a, b])!.token.issuer).toBe('xStocks');
  });
  it('ignores empty quotes', () => {
    expect(bestQuote([priceQuote(tok(), 100, 0n, 0, 200)])).toBeNull();
  });
});

describe('guard', () => {
  it('holds back a leg priced too far over CoinGecko', () => {
    const q = priceQuote(tok(), 100, 48_000_000n, 0.2, 200); // $208.33, +4.2%
    const v = check(q, DEFAULT_GUARD);
    expect(v.ok).toBe(false);
  });
  it('holds back a leg that moves the pool too much', () => {
    const q = priceQuote(tok(), 100, 50_000_000n, 2.5, 200);
    expect(check(q, DEFAULT_GUARD).ok).toBe(false);
  });
  it('passes a fair leg', () => {
    expect(check(priceQuote(tok(), 100, 49_950_000n, 0.1, 200), DEFAULT_GUARD).ok).toBe(true);
  });
  it('bps', () => {
    expect(bps(101, 100)).toBeCloseTo(100);
  });
});

describe('pool sizing', () => {
  it('matches the constant-product impact', () => {
    const R = 1_000_000, Q = R / 2;
    const s = sizeForImpact(R, 1);
    expect(((1 + s / Q) ** 2 - 1) * 100).toBeCloseTo(1, 6);
  });
});

describe('summary', () => {
  it('weights the premium by dollars', () => {
    const legs = [
      { q: { usdIn: 100, premiumBps: 100 } as never, ok: true },
      { q: { usdIn: 300, premiumBps: 0 } as never, ok: true },
      { q: { usdIn: 999, premiumBps: 900 } as never, ok: false },
    ];
    const s = summarize(legs);
    expect(s.usd).toBe(400);
    expect(s.costUsd).toBeCloseTo(100 - 100 / 1.01, 6);
  });
});

describe('rebalance', () => {
  it('sells the overweight, buys the underweight, sells first', () => {
    const t = rebalance([{ t: 'A', usd: 70 }, { t: 'B', usd: 30 }], { A: 0.5, B: 0.5 });
    expect(t).toEqual([{ t: 'A', side: 'sell', usd: 20 }, { t: 'B', side: 'buy', usd: 20 }]);
  });
  it('leaves positions inside the band alone', () => {
    expect(rebalance([{ t: 'A', usd: 51 }, { t: 'B', usd: 49 }], { A: 0.5, B: 0.5 })).toEqual([]);
  });
  it('puts new cash to work', () => {
    const t = rebalance([{ t: 'A', usd: 50 }], { A: 0.5, B: 0.5 }, 50);
    expect(t).toEqual([{ t: 'B', side: 'buy', usd: 50 }]);
  });
  it('sells what is no longer in the basket', () => {
    const t = rebalance([{ t: 'A', usd: 50 }, { t: 'C', usd: 50 }], { A: 1 });
    expect(t[0]).toEqual({ t: 'C', side: 'sell', usd: 50 });
  });
  it('drift in points', () => {
    expect(drift([{ t: 'A', usd: 70 }, { t: 'B', usd: 30 }], { A: 0.5, B: 0.5 }).A).toBeCloseTo(20);
  });
});

describe('backtest', () => {
  const d = (i: number) => 1_700_000_000 + i * 86_400;
  const closes = {
    A: [[d(0), 10], [d(1), 11], [d(2), 12]] as [number, number][],
    B: [[d(1), 100], [d(2), 90]] as [number, number][],
  };
  it('starts when every leg has a price', () => {
    const r = backtest(closes, { A: 0.5, B: 0.5 }, 100);
    expect(r.start).toBe(d(1));
    expect(r.points[0].value).toBeCloseTo(100);
    // A +9.09%, B −10% on $50 each
    expect(r.points[1].value).toBeCloseTo(50 * 12 / 11 + 50 * 0.9);
  });
  it('reports legs without history', () => {
    expect(backtest(closes, { A: 0.5, Z: 0.5 }, 100).missing).toEqual(['Z']);
  });
  it('max drawdown', () => {
    expect(maxDrawdown([{ t: 0, value: 100 }, { t: 1, value: 120 }, { t: 2, value: 90 }, { t: 3, value: 130 }])).toBeCloseTo(0.25);
  });
});

describe('US session', () => {
  it('knows the regular session in New York time', () => {
    expect(session(new Date('2026-12-14T15:00:00Z'))).toBe('open');      // Mon 10:00 ET
    expect(session(new Date('2026-12-14T22:00:00Z'))).toBe('after');     // Mon 17:00 ET
    expect(session(new Date('2026-12-12T15:00:00Z'))).toBe('weekend');   // Sat
    expect(session(new Date('2026-12-25T15:00:00Z'))).toBe('holiday');   // Christmas
    expect(session(new Date('2026-12-15T06:00:00Z'))).toBe('overnight'); // Tue 01:00 ET
  });
  it('finds the next open across a weekend', () => {
    expect(nextOpen(new Date('2026-12-12T15:00:00Z')).toISOString()).toBe('2026-12-14T14:30:00.000Z');
  });
});

import { reference } from './reference';
import { canTrade } from './basket';

describe('CoinGecko reference', () => {
  it('is the median of the issuers', () => {
    expect(reference([{ p: 340.9, w: 0 }, { p: 341.3, w: 0 }, { p: 339.9, w: 0 }])).toBe(340.9);
    expect(reference([{ p: 100, w: 0 }, { p: 101, w: 0 }])).toBe(100.5);
  });
  it('ignores a stale market far from the rest', () => {
    expect(reference([{ p: 127.95, w: 0 }, { p: 128.08, w: 0 }, { p: 182.47, w: 0 }, { p: 127.77, w: 0 }])).toBe(127.95);
  });
  it('lets CoinGecko\'s RWA aggregate decide when two issuers disagree', () => {
    // RBLX on Dec 11: Backpack 71.64, xStocks 58.04 (stale); CoinGecko RWA 71.27.
    const pts = [{ p: 71.64, w: 0 }, { p: 58.04, w: 0 }];
    expect(reference(pts)).toBeNull();
    expect(reference(pts, 71.27)).toBe(71.64);
  });
  it('is null without prices', () => {
    expect(reference([])).toBeNull();
  });
});

describe('what can be bought', () => {
  const k = (o: object) => ({ id: 'x', issuer: 'xStocks', sym: 'X', mint: 'm', dec: 8, mult: 1, p: 1, v24: 0, liq: 0, pool: null, dex: null, ...o }) as never;
  it('needs a pool with liquidity, except Ondo which market makers quote by RFQ', () => {
    expect(canTrade(k({ pool: 'p', liq: 1000 }))).toBe(true);
    expect(canTrade(k({ pool: 'p', liq: 0 }))).toBe(false);
    expect(canTrade(k({ issuer: 'Ondo', v24: 5e5 }))).toBe(true);
    expect(canTrade(k({ issuer: 'Ondo', v24: 0 }))).toBe(false);
  });
});

import { cgPerShare, unitVote } from './reference';

describe('CoinGecko unit (per share or per token)', () => {
  // Fills from Dec 11: ABT on Ondo (mult 1.0203) fills at $104.45/share, CoinGecko says 104.48;
  // ACN on Ondo (mult 1.0391) fills at $236.96/share, CoinGecko says 243.02: 1.3% off read per
  // token, 2.6% off read per share.
  it('learns which unit a CoinGecko price is in', () => {
    expect(unitVote(104.48, 1.0203, 104.45)).toBe('share');
    expect(unitVote(243.02, 1.0391, 236.96)).toBe('token');
  });
  it('cannot tell when the multiplier is about 1', () => {
    expect(unitVote(341.3, 1.0005, 341.5)).toBeNull();
  });
  it('converts per-token prices to per share', () => {
    expect(cgPerShare(243.02, 1.0391, 'token')).toBeCloseTo(233.88, 2);
    expect(cgPerShare(104.48, 1.0203)).toBe(104.48);
  });
});

describe('mint controls', () => {
  const k = (o: object) => ({ id: 'x', issuer: 'xStocks', sym: 'X', mint: 'm', dec: 8, mult: 1, p: 1, v24: 1e6, liq: 1e6, pool: 'p', dex: null, ...o }) as never;
  it('skips tokens a normal wallet cannot receive', () => {
    expect(canTrade(k({}))).toBe(true);
    expect(canTrade(k({ blocked: 'approved wallets only' }))).toBe(false);
    expect(canTrade(k({ blocked: 'transfers paused' }))).toBe(false);
  });
});

describe('rebalance budget', () => {
  it('never buys more than the sells raise plus new cash', () => {
    // Ten positions inside the band, one over, one empty: the band leaves most alone.
    const h = [
      ...Array.from({ length: 9 }, (_, i) => ({ t: `S${i}`, usd: 100 })),
      { t: 'BIG', usd: 125 }, { t: 'NEW', usd: 1 },
    ];
    const target = Object.fromEntries(h.map((x) => [x.t, 1]));
    const tr = rebalance(h, target, 0);
    const sells = tr.filter((x) => x.side === 'sell').reduce((s, x) => s + x.usd, 0);
    const buys = tr.filter((x) => x.side === 'buy').reduce((s, x) => s + x.usd, 0);
    expect(buys).toBeLessThanOrEqual(sells + 0.01);
    expect(tr[0].side).toBe('sell');
  });
});

import { despike } from './basket';

describe('back-test data', () => {
  it('drops a one-day bad print but keeps real moves', () => {
    const d = (i: number) => i * 86_400;
    expect(despike([[d(0), 100], [d(1), 180], [d(2), 102]]).map((x) => x[1])).toEqual([100, 101, 102]);
    // MU on CoinGecko over the July 4 weekend: two bad closes.
    expect(despike([[d(0), 974.18], [d(1), 5254.98], [d(2), 5963.33], [d(3), 973.83]]).map((x) => Math.round(x[1])))
      .toEqual([974, 974, 974, 974]);
    // A real jump that holds is kept.
    expect(despike([[d(0), 100], [d(1), 140], [d(2), 141]]).map((x) => x[1])).toEqual([100, 140, 141]);
  });
});


import { summarizeSurvey } from './survey';

describe('hourly check summary', () => {
  it('reads the latest run and the issuer gap', () => {
    const tok = (mint: string, issuer: string) => ({ id: mint, issuer, sym: mint, mint, dec: 8, mult: 1, p: 1, v24: 2e6, liq: 1e6, pool: 'p', dex: null });
    const U = { updated: '', sol: 1, stocks: [{ t: 'AAPL', name: 'Apple', kind: 'stock', ref: 1, ch24: 0, tokens: [tok('a', 'xStocks'), tok('b', 'Ondo'), tok('c', 'Remora')] }] } as never;
    const P = { updated: '', series: { a: [[1000, 20, 30]], b: [[1000, 5, 10]], c: [[1000, 4000, null]] }, units: { a: [0, 3], b: [3, 0] } } as never;
    const s = summarizeSurvey(U, P)!;
    expect(s.tokens).toBe(3);
    expect(s.gapMedian).toBe(15);          // the Remora outlier is not a real choice
    expect(s.widest).toEqual({ t: 'AAPL', gap: 15, cheap: 'Ondo', dear: 'xStocks' });
    expect(s.perToken).toBe(1);
  });
});
