// Hourly fair-price survey. For every tradable token: what does $100 of it really cost through
// Jupiter, and what does selling $100 worth really pay, against the stock's CoinGecko reference?
// Appends one point per token to data/premiums.json (30 days kept), tagged with the US session
// so the app can show how much more the same trade costs while Wall Street is closed.
//
//   node scripts/collect.mjs

import { reference } from './reference.mjs';
import { CG, JUP, USDC, get, readJson, writeJson, round, median, sleep } from './lib.mjs';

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

const P = await readJson('data/premiums.json', { series: {} });
const ts = Math.floor(Date.now() / 1000);
let n = 0;
for (const s of U.stocks) {
  // Today's per-share reference from the issuers' CoinGecko prices (scripts/reference.mjs).
  const ref = reference(s.tokens.filter((k) => px[k.id]?.usd).map((k) => ({ p: px[k.id].usd, mult: k.mult, w: k.v24 })));
  if (!ref) continue;
  for (const k of s.tokens) {
    // AMM pool, or Ondo (quoted by RFQ market makers, no pool) — same rule as the app's canTrade().
    if (!((k.pool && k.liq > 0) || (k.issuer === 'Ondo' && k.v24 > 0))) continue;
    const unit = (raw) => (Number(raw) / 10 ** k.dec) * (k.mult || 1);
    const bought = await out(USDC, k.mint, BigInt(SIZE * 1e6));
    await sleep(1100);
    const sellRaw = BigInt(Math.floor(((SIZE / ref) / (k.mult || 1)) * 10 ** k.dec));
    const got = await out(k.mint, USDC, sellRaw);
    await sleep(1100);
    const buyBps = bought ? round((SIZE / unit(bought) / ref - 1) * 10_000, 4) : null;
    const sellBps = got ? round((1 - (Number(got) / 1e6) / (unit(sellRaw) * ref)) * 10_000, 4) : null;
    (P.series[k.mint] ??= []).push([ts, buyBps, sellBps]);
    P.series[k.mint] = P.series[k.mint].slice(-KEEP);
    n++;
  }
}
P.updated = new Date().toISOString();
await writeJson('data/premiums.json', P);
console.log(`surveyed ${n} tokens`);
