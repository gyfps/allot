// Prices a basket: for every leg, quote each issuer's token through Jupiter for the leg's amount,
// convert to dollars per share (decimals and scaled-UI multiplier applied), compare with CoinGecko,
// keep the cheapest, and run the guard. Then, on Buy: fresh orders for the chosen tokens.

import { bestQuote, check, priceQuote, type Guard, type LegQuote, type Verdict } from './basket';
import { impactPct, order, routeLabel, SOL, USDC, type Order } from './jupiter';
import type { Stock, Token } from './types';
import { tradable } from './basket';
import { cgPerShare, reference } from './reference';

export type Pay = 'USDC' | 'SOL';
export const payMint = (p: Pay) => (p === 'USDC' ? USDC : SOL);

export interface Option extends LegQuote { route: string; rfq: boolean }
export interface OptionError { token: Token; error: string }

export interface Leg {
  stock: Stock;
  usd: number;
  ref: number | null;                 // live CoinGecko reference used for this pricing
  options: Option[];
  errors: OptionError[];
  best: Option | null;
  verdict: Verdict;
}

/**
 * The stock's per-share CoinGecko reference from its issuers' live CoinGecko prices (see
 * reference.ts for how multipliers and stale markets are handled). Falls back to the data job's value.
 */
export function refPrice(s: Stock, live: Record<string, number>): number | null {
  const pts = s.tokens.filter((k) => live[k.id]).map((k) => ({ p: cgPerShare(live[k.id], k.mult, k.cgUnit), w: k.v24 ?? 0 }));
  return reference(pts, s.rwa) ?? (s.ref || null);
}

/** Input amount in on-chain units for a dollar amount. */
export function inputRaw(usd: number, pay: Pay, solUsd: number | null): bigint {
  if (pay === 'USDC') return BigInt(Math.floor(usd * 1e6));
  if (!solUsd) throw new Error('No SOL price');
  return BigInt(Math.floor((usd / solUsd) * 1e9));
}

/** Runs `fn` over `items` with at most `n` in flight. */
export async function pool<T, R>(items: T[], n: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

/** A reference older than this is not a fair price to check against. */
export const STALE_MS = 3 * 3600_000;

export async function priceLeg(stock: Stock, usd: number, ref: number | null, pay: Pay, solUsd: number | null, guard: Guard, signal?: AbortSignal, refAgeMs = 0): Promise<Leg> {
  const tokens = tradable(stock);
  const options: Option[] = [];
  const errors: OptionError[] = [];
  const amount = inputRaw(usd, pay, solUsd);
  await pool(tokens, 2, async (token) => {
    try {
      const o = await order(payMint(pay), token.mint, amount, undefined, signal);
      options.push({ ...priceQuote(token, usd, BigInt(o.outAmount), impactPct(o), ref), route: routeLabel(o), rfq: o.swapType === 'rfq' });
    } catch (e) {
      errors.push({ token, error: (e as Error).message });
    }
  });
  options.sort((a, b) => a.price - b.price);
  const best = bestQuote(options) as Option | null;
  const verdict: Verdict = !tokens.length
    ? { ok: false, why: 'no Solana pool for any of its tokens yet' }
    : !best ? { ok: false, why: errors.every((e) => /route/i.test(e.error)) ? 'no route right now' : `Jupiter is not answering right now (${errors[0]?.error ?? 'unknown'})` }
    : refAgeMs > STALE_MS ? { ok: false, why: `CoinGecko's price for it is ${Math.round(refAgeMs / 3600_000)} hours old, too old to check against` }
    : check(best, guard);
  return { stock, usd, ref, options, errors, best, verdict };
}

export interface Fill {
  leg: Leg;
  order?: Order;
  signature?: string;
  status: 'pending' | 'signed' | 'done' | 'failed' | 'skipped';
  shares?: number;
  price?: number;
  premiumBps?: number | null;
  error?: string;
}
