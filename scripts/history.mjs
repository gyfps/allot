// Daily closes for the backtest: one year of CoinGecko history per stock, from its most-traded
// token, topped up incrementally on later runs. Writes data/history.json.
//
//   node scripts/history.mjs        (FULL_HISTORY=1 refetches the whole year)

import { CG, get, readJson, writeJson, round } from './lib.mjs';

const U = await readJson('data/universe.json', null);
if (!U) throw new Error('run universe.mjs first');
const prev = await readJson('data/history.json', { closes: {}, src: {} });
const full = process.env.FULL_HISTORY === '1';
// Start from what we have; a run that runs out of time keeps everything fetched so far.
const out = { updated: new Date().toISOString(), closes: { ...(prev.closes ?? {}) }, src: { ...(prev.src ?? {}) } };
const BUDGET = Number(process.env.HISTORY_BUDGET_MIN || 20) * 60_000;
const started = Date.now();
const day = (ms) => Math.floor(ms / 86_400_000) * 86_400;

// Missing or stale stocks first.
const lastOf = (t) => prev.closes?.[t]?.at(-1)?.[0] ?? 0;
const order = [...U.stocks].sort((a, b) => lastOf(a.t) - lastOf(b.t));
for (const s of order) {
  if (Date.now() - started > BUDGET) { console.log('time budget reached; the rest next run'); break; }
  const lead = [...s.tokens].sort((a, b) => (b.v24 ?? 0) - (a.v24 ?? 0))[0];
  if (!lead) continue;
  const old = prev.src?.[s.t] === lead.id ? prev.closes?.[s.t] ?? [] : [];
  // Already has yesterday's close: nothing to do until tomorrow.
  if (!full && old.length && old.at(-1)[0] >= day(Date.now()) - 86_400) continue;
  const fresh = !full && old.length && old.at(-1)[0] > Date.now() / 1000 - 5 * 86_400;
  try {
    const j = await get(`${CG}/coins/${lead.id}/market_chart?vs_currency=usd&days=${fresh ? 7 : 365}&interval=daily`);
    const m = new Map(fresh ? old : []);
    for (const [ms, p] of j.prices ?? []) if (p > 0) m.set(day(ms), round(p));
    out.closes[s.t] = [...m.entries()].sort((a, b) => a[0] - b[0]);
    out.src[s.t] = lead.id;
  } catch (e) {
    console.warn(`  ${s.t}: ${e.message}`);
  }
}
await writeJson('data/history.json', out);
console.log(`history for ${Object.keys(out.closes).length} stocks`);
