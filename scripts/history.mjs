// Daily closes for the backtest: one year of CoinGecko history per stock, from one of its
// tokens (see `lead`), topped up incrementally on later runs. Writes data/history.json.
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

// The app's starting sets first (SPY is the benchmark), then missing or stale stocks.
const PRESET = ['SPY', 'AAPL', 'MSFT', 'NVDA', 'GOOGL', 'AMZN', 'META', 'TSLA', 'AMD', 'AVGO', 'TSM', 'INTC', 'MU', 'QCOM', 'ARM',
  'QQQ', 'VTI', 'IWM', 'KO', 'PEP', 'PG', 'JNJ', 'XOM', 'CVX', 'ABBV', 'MCD', 'COIN', 'MSTR', 'HOOD', 'CRCL', 'MARA'];
const rank = (t) => (PRESET.includes(t) ? PRESET.indexOf(t) : 1e3);
const lastOf = (t) => prev.closes?.[t]?.at(-1)?.[0] ?? 0;
const order = [...U.stocks].sort((a, b) => (lastOf(a.t) - lastOf(b.t)) || (rank(a.t) - rank(b.t)));
for (const s of order) {
  if (Date.now() - started > BUDGET) { console.log('time budget reached; the rest next run'); break; }
  // Keep the token we started with; otherwise xStocks (the longest history on Solana), else the most traded.
  const lead = s.tokens.find((k) => k.id === prev.src?.[s.t]) ?? s.tokens.find((k) => k.issuer === 'xStocks')
    ?? [...s.tokens].sort((a, b) => (b.v24 ?? 0) - (a.v24 ?? 0))[0];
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
// A short series (the token listed late) holds back every basket that includes the stock: try the
// stock's other tokens, one per run, and keep whichever reaches furthest back. Returns are what the
// back-test uses, so a different token's price level (per token or per share) does not matter.
out.tried = { ...(prev.tried ?? {}) };
const yearAgo = Date.now() / 1000 - 335 * 86_400;
for (const s of [...U.stocks].sort((a, b) => rank(a.t) - rank(b.t))) {
  if (Date.now() - started > BUDGET) break;
  const cur = out.closes[s.t];
  if (cur?.length && cur[0][0] <= yearAgo) continue;
  const tried = new Set([...(out.tried[s.t] ?? []), out.src[s.t]]);
  const alt = [...s.tokens].sort((a, b) => (b.v24 ?? 0) - (a.v24 ?? 0)).find((k) => !tried.has(k.id));
  if (!alt) continue;
  out.tried[s.t] = [...tried].filter(Boolean);
  try {
    const j = await get(`${CG}/coins/${alt.id}/market_chart?vs_currency=usd&days=365&interval=daily`);
    const m = new Map();
    for (const [ms, p] of j.prices ?? []) if (p > 0) m.set(day(ms), round(p));
    const series = [...m.entries()].sort((a, b) => a[0] - b[0]);
    if (series.length && (!cur?.length || series[0][0] < cur[0][0] - 7 * 86_400) && series.at(-1)[0] >= day(Date.now()) - 3 * 86_400) {
      out.closes[s.t] = series; out.src[s.t] = alt.id;
      console.log(`  ${s.t}: longer history from ${alt.id}`);
    }
  } catch (e) { console.warn(`  ${s.t} (${alt.id}): ${e.message}`); }
}
await writeJson('data/history.json', out);
console.log(`history for ${Object.keys(out.closes).length} stocks`);
