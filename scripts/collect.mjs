// Hourly fair-price survey. For every tradable token: what does $100 of it really cost through
// Jupiter, and what does selling $100 worth really pay, against the stock's CoinGecko reference?
// Appends one point per token to data/premiums.json (30 days kept), tagged with the US session
// so the app can show how much more the same trade costs while Wall Street is closed.
//
//   node scripts/collect.mjs

import { reference, cgUnit, cgPerShare, unitVote } from './reference.mjs';
import { rwaPrices } from './rwa.mjs';
import { CG, JUP, USDC, get, readJson, writeJson, round, sleep } from './lib.mjs';

const U = await readJson('data/universe.json', null);
if (!U) throw new Error('run universe.mjs first');
const KEEP = 30 * 24;
const SIZE = 100; // dollars

const ids = U.stocks.flatMap((s) => s.tokens.map((k) => k.id));
const px = {};
for (let i = 0; i < ids.length; i += 150) {
  Object.assign(px, await get(`${CG}/simple/price?ids=${ids.slice(i, i + 150).join(',')}&vs_currencies=usd`));
}

async function out(inputMint, outputMint, amount) {
  for (let i = 0; i < 3; i++) {
    const r = await fetch(`${JUP}/order?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amount}`).catch(() => null);
    if (r?.ok) {
      const o = await r.json();
      return o.outAmount && o.outAmount !== '0' ? BigInt(o.outAmount) : null;
    }
    if (r && r.status !== 429 && r.status >= 400 && r.status < 500) return null;
    await sleep(3000 * (i + 1));
  }
  return null;
}

// CoinGecko's RWA aggregate per stock, refreshed hourly (tie-breaker when issuers disagree).
const RWA = await rwaPrices();
for (const s of U.stocks) if (RWA[s.t]) { s.rwa = round(RWA[s.t].p); s.rwaId = RWA[s.t].id; }

const P = await readJson('data/premiums.json', { series: {} });
P.units ??= {};
const ts = Math.floor(Date.now() / 1000);
const canTrade = (k) => !k.blocked && ((k.pool && k.liq > 0) || (k.issuer === 'Ondo' && k.v24 > 0)); // same rule as the app
let n = 0;
for (const s of U.stocks) {
  // 1. Real fills, in dollars per share: buy $100, and sell about $100 worth.
  const fills = [];
  for (const k of s.tokens) {
    const p = px[k.id]?.usd;
    if (!canTrade(k) || !p) continue;
    const perShare = (raw) => (Number(raw) / 10 ** k.dec) * (k.mult || 1);
    const bought = await out(USDC, k.mint, BigInt(SIZE * 1e6));
    await sleep(1100);
    const sellRaw = BigInt(Math.floor((SIZE / p) * 10 ** k.dec)); // ~$100 whichever unit p is in
    const got = await out(k.mint, USDC, sellRaw);
    await sleep(1100);
    const buy = bought ? SIZE / perShare(bought) : null;
    const sell = got ? Number(got) / 1e6 / perShare(sellRaw) : null;
    fills.push({ k, p, buy, sell });
  }
  // 2. Learn each token's CoinGecko unit from the mid of its fills (votes decay: last ~48 kept).
  for (const f of fills) {
    const mid = f.buy && f.sell ? (f.buy + f.sell) / 2 : null;
    const v = unitVote(f.p, f.k.mult, mid);
    if (!v) continue;
    const c = (P.units[f.k.mint] ??= [0, 0]);
    c[v === 'token' ? 1 : 0]++;
    if (c[0] + c[1] > 48) { c[0] *= 0.9; c[1] *= 0.9; }
    P.units[f.k.mint] = c.map((x) => round(x, 4));
  }
  // 3. Per-share reference, then each token's premium against it.
  const ref = reference(s.tokens.filter((k) => px[k.id]?.usd).map((k) => ({
    p: cgPerShare(px[k.id].usd, k.mult, cgUnit(P.units[k.mint])), w: k.v24 ?? 0,
  })), s.rwa);
  if (ref) s.ref = round(ref);
  if (!ref) continue;
  for (const f of fills) {
    const buyBps = f.buy ? round((f.buy / ref - 1) * 10_000, 4) : null;
    const sellBps = f.sell ? round((1 - f.sell / ref) * 10_000, 4) : null;
    (P.series[f.k.mint] ??= []).push([ts, buyBps, sellBps]);
    P.series[f.k.mint] = P.series[f.k.mint].slice(-KEEP);
    n++;
  }
  // Keep the universe's view of the unit current for the app.
  for (const k of s.tokens) if (cgUnit(P.units[k.mint]) === 'token') k.cgUnit = 'token'; else delete k.cgUnit;
}
P.updated = new Date().toISOString();
U.priced = P.updated;
await writeJson('data/premiums.json', P);
await writeJson('data/universe.json', U);
console.log(`surveyed ${n} tokens; ${Object.values(P.units).filter((c) => c[1] > c[0]).length} quoted per token on CoinGecko`);
