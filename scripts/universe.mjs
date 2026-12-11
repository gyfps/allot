// Builds data/universe.json: every US stock and ETF that has a tokenized version on Solana,
// grouped by ticker across issuers (xStocks, Backpack, Ondo, Remora), with CoinGecko prices,
// GeckoTerminal liquidity and each mint's decimals and scaled-UI multiplier read on-chain.
//
//   node scripts/universe.mjs

import { reference, cgUnit, cgPerShare } from './reference.mjs';
import { rwaPrices } from './rwa.mjs';
import { CG, GT, get, rpc, readJson, writeJson, round, median, sleep } from './lib.mjs';

const ISSUERS = [
  { issuer: 'xStocks', id: /-xstock$/, sym: /x$/i },
  { issuer: 'Ondo', id: /ondo-tokenized/, sym: /on$/i },
  { issuer: 'Backpack', id: /-backpack-securities$/, sym: null },
  { issuer: 'Remora', id: /-rstock$|remora/, sym: /r$/i },
];
const ETF = /\b(etf|trust|fund|s&p 500|nasdaq|index|spdr|ishares|vanguard|invesco)\b/i;

const norm = (s) => s.toLowerCase()
  .replace(/\(.*?\)/g, ' ')
  .replace(/\b(xstocks?|rstocks?|ondo|tokenized|stock|backpack|securities|common|class [a-c]|inc|corp(oration)?|co|company|holdings?|group|plc|ltd|n\.?v|s\.?a|the|ordinary shares|ads|adr)\b/g, ' ')
  .replace(/[^a-z0-9&]+/g, ' ').trim();

console.log('coins/list…');
const list = await get(`${CG}/coins/list?include_platform=true`);
const cands = [];
for (const c of list) {
  const mint = c.platforms?.solana;
  if (!mint) continue;
  const iss = ISSUERS.find((i) => i.id.test(c.id));
  if (iss) cands.push({ id: c.id, mint, issuer: iss.issuer, cgSym: c.symbol, cgName: c.name });
}
console.log(`${cands.length} tokenized-stock coins on Solana`);

console.log('markets…');
const mk = {};
for (let i = 0; i < cands.length; i += 200) {
  const ids = cands.slice(i, i + 200).map((c) => c.id).join(',');
  for (const m of await get(`${CG}/coins/markets?vs_currency=usd&ids=${ids}&per_page=250&price_change_percentage=24h`)) mk[m.id] = m;
}

// Ticker: from the issuer's symbol convention (AAPLx, AAPLon, AAPLr); Backpack (no suffix) joins by name.
const tickerOf = (c) => {
  const iss = ISSUERS.find((i) => i.issuer === c.issuer);
  const s = c.cgSym.toUpperCase();
  if (iss.sym && iss.sym.test(s)) return s.replace(iss.sym, '').toUpperCase();
  return null;
};
const byName = {};
for (const c of cands) {
  c.t = tickerOf(c);
  if (c.t) (byName[norm(c.cgName)] ??= new Set()).add(c.t);
}
for (const c of cands) {
  if (!c.t) {
    const s = byName[norm(c.cgName)];
    if (s?.size === 1) c.t = [...s][0];
    else if (/^[A-Z.]{1,6}$/i.test(c.cgSym)) c.t = c.cgSym.toUpperCase();
  }
}

// Most of these coins never trade. Keep the ones with a market: some 24h volume on CoinGecko,
// or any xStocks token (the deepest issuer on Solana), then look up pools only for those.
const live = cands.filter((c) => mk[c.id]?.current_price && ((mk[c.id].total_volume ?? 0) >= 1000 || c.issuer === 'xStocks'));
const liveT = new Set(live.map((c) => c.t).filter(Boolean));
const keep = cands.filter((c) => c.t && liveT.has(c.t) && mk[c.id]?.current_price);
console.log(`${keep.length} tokens across ${liveT.size} stocks have a market`);

console.log('pools…');
const gt = {};
const mints = keep.map((c) => c.mint);
for (let i = 0; i < mints.length; i += 30) {
  const chunk = mints.slice(i, i + 30);
  try {
    const j = await get(`${GT}/networks/solana/tokens/multi/${chunk.join(',')}?include=top_pools`);
    const pools = Object.fromEntries((j.included ?? []).filter((x) => x.type === 'pool').map((p) => [p.id, p]));
    for (const t of j.data ?? []) {
      const a = t.attributes;
      const top = t.relationships?.top_pools?.data?.map((r) => pools[r.id]).filter(Boolean) ?? [];
      const best = top.sort((x, y) => Number(y.attributes.reserve_in_usd || 0) - Number(x.attributes.reserve_in_usd || 0))[0];
      gt[a.address] = {
        dec: a.decimals,
        liq: best ? Number(best.attributes.reserve_in_usd) : null,
        pool: best?.attributes.address ?? null,
        dex: best?.relationships?.dex?.data?.id ?? null,
      };
    }
  } catch (e) { console.warn('  GT', e.message); }
  if (GT.includes('geckoterminal')) await sleep(2500); // GeckoTerminal public limit: 30 calls/min
}

console.log('mint accounts…');
const chain = {};
for (let i = 0; i < mints.length; i += 100) {
  const chunk = mints.slice(i, i + 100);
  const res = await rpc('getMultipleAccounts', [chunk, { encoding: 'jsonParsed' }]);
  res.value.forEach((acc, k) => {
    const info = acc?.data?.parsed?.info;
    if (!info) return;
    const of = (name) => (info.extensions ?? []).find((e) => e.extension === name)?.state;
    const ext = of('scaledUiAmountConfig');
    // A mint whose new accounts start frozen only reaches issuer-approved wallets; a paused one
    // cannot move at all. Either way a normal wallet cannot buy it.
    const blocked = of('defaultAccountState')?.accountState === 'frozen' ? 'approved wallets only' : of('pausableConfig')?.paused ? 'transfers paused' : null;
    let mult = 1;
    if (ext) {
      const now = Date.now() / 1000;
      mult = Number(ext.newMultiplierEffectiveTimestamp) && now >= Number(ext.newMultiplierEffectiveTimestamp) ? Number(ext.newMultiplier) : Number(ext.multiplier);
    }
    chain[chunk[k]] = { dec: info.decimals, mult: mult || 1, program: acc.owner, blocked };
  });
}

// Which tokens CoinGecko quotes per token rather than per share, as learned by the survey.
const UNITS = (await readJson('data/premiums.json', { units: {} })).units ?? {};
const groups = {};
for (const c of keep) {
  const m = mk[c.id];
  if (!c.t || !m || !m.current_price) continue;
  const g = gt[c.mint] ?? {};
  const ch = chain[c.mint] ?? {};
  (groups[c.t] ??= []).push({
    id: c.id, issuer: c.issuer, sym: ({ xStocks: `${c.t}x`, Ondo: `${c.t}on`, Remora: `${c.t}r` })[c.issuer] ?? m.symbol.toUpperCase(),
    mint: c.mint, dec: ch.dec ?? g.dec ?? 0, mult: round(ch.mult ?? 1, 12),
    p: round(m.current_price), v24: round(m.total_volume, 4), liq: round(g.liq, 4), pool: g.pool ?? null, dex: g.dex ?? null,
    ...(cgUnit(UNITS[c.mint]) === 'token' ? { cgUnit: 'token' } : {}),
    ...(ch.blocked ? { blocked: ch.blocked } : {}),
    _ch24: m.price_change_percentage_24h, _name: m.name, _img: m.image,
  });
}

// CoinGecko's RWA aggregate per stock: a tie-breaker when issuers' prices disagree.
const rwa = await rwaPrices();

const stocks = [];
for (const [t, tokens] of Object.entries(groups)) {
  // Per-share reference: multiplier-aware, volume-weighted, stale markets dropped (scripts/reference.mjs).
  const R = rwa[t];
  const ref = reference(tokens.map((k) => ({ p: cgPerShare(k.p, k.mult, k.cgUnit), w: k.v24 })), R?.p);
  const lead = [...tokens].sort((a, b) => (b.v24 ?? 0) - (a.v24 ?? 0))[0];
  const name = lead._name.replace(/\s*\(.*?\)\s*/g, ' ').replace(/\b(xStock|rStock|Tokenized Stock|Backpack Securities)\b/gi, '').replace(/\s+/g, ' ').trim();
  stocks.push({
    t, name: R?.name || name, kind: R?.type === 'etf' || ETF.test(lead._name) ? 'etf' : 'stock', ref: round(ref), rwa: round(R?.p), rwaId: R?.id, ch24: round(lead._ch24, 4), img: lead._img,
    tokens: tokens.sort((a, b) => (b.liq ?? 0) - (a.liq ?? 0)).map(({ _ch24, _name, _img, ...k }) => k),
  });
}
stocks.sort((a, b) => a.t.localeCompare(b.t));

const sol = (await get(`${CG}/simple/price?ids=solana&vs_currencies=usd`)).solana?.usd ?? null;
await writeJson('data/universe.json', { updated: new Date().toISOString(), sol, stocks });
await writeJson('data/candidates.json', cands.map(({ id, mint, issuer, cgSym, cgName, t }) => ({ id, issuer, sym: cgSym, name: cgName, t, mint })));
console.log(`${stocks.length} stocks, ${stocks.reduce((s, x) => s + x.tokens.length, 0)} tokens; ${stocks.filter((s) => s.tokens.some((k) => k.pool)).length} tradable`);
