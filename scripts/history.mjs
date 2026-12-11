// Daily closes for the backtest: one year of CoinGecko history per stock, from its most-traded
// token, topped up incrementally on later runs. Writes data/history.json.
//
//   node scripts/history.mjs        (FULL_HISTORY=1 refetches the whole year)

import { CG, get, readJson, writeJson, round } from './lib.mjs';

const U = await readJson('data/universe.json', null);
if (!U) throw new Error('run universe.mjs first');
const prev = await readJson('data/history.json', { closes: {}, src: {} });
const full = process.env.FULL_HISTORY === '1';
const out = { updated: new Date().toISOString(), closes: {}, src: {} };
const day = (ms) => Math.floor(ms / 86_400_000) * 86_400;

for (const s of U.stocks) {
  const lead = [...s.tokens].sort((a, b) => (b.v24 ?? 0) - (a.v24 ?? 0))[0];
  if (!lead) continue;
  const old = prev.src?.[s.t] === lead.id ? prev.closes?.[s.t] ?? [] : [];
  const fresh = !full && old.length && old.at(-1)[0] > Date.now() / 1000 - 5 * 86_400;
  try {
    const j = await get(`${CG}/coins/${lead.id}/market_chart?vs_currency=usd&days=${fresh ? 7 : 365}&interval=daily`);
    const m = new Map(fresh ? old : []);
    for (const [ms, p] of j.prices ?? []) if (p > 0) m.set(day(ms), round(p));
    out.closes[s.t] = [...m.entries()].sort((a, b) => a[0] - b[0]);
    out.src[s.t] = lead.id;
  } catch (e) {
    console.warn(`  ${s.t}: ${e.message}`);
    if (old.length) { out.closes[s.t] = old; out.src[s.t] = lead.id; }
  }
}
await writeJson('data/history.json', out);
console.log(`history for ${Object.keys(out.closes).length} stocks`);
