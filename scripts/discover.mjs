// One-off: dump every Solana tokenized-stock coin CoinGecko knows, to design the grouping.
const CG = 'https://api.coingecko.com/api/v3';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(u) { for (let i = 0; i < 6; i++) { const r = await fetch(u); if (r.ok) return r.json(); console.warn(r.status, u); await sleep(20000 * (i + 1)); } throw new Error(u); }
const list = await get(`${CG}/coins/list?include_platform=true`);
const sol = list.filter((c) => c.platforms?.solana);
const re = /xstock|backpack|ondo|rstock|bstock|tokenized|prestock|remora|stock/i;
const cand = sol.filter((c) => re.test(c.id + ' ' + c.name));
console.log('solana coins', sol.length, 'candidates', cand.length);
const out = [];
for (let i = 0; i < cand.length; i += 200) {
  await sleep(7000);
  const ids = cand.slice(i, i + 200).map((c) => c.id).join(',');
  const m = await get(`${CG}/coins/markets?vs_currency=usd&ids=${ids}&per_page=250`);
  for (const x of m) out.push({ id: x.id, sym: x.symbol, name: x.name, p: x.current_price, mc: x.market_cap, v: x.total_volume, mint: cand.find((c) => c.id === x.id).platforms.solana });
}
const cats = [];
for (const c of ['xstocks-ecosystem', 'bstocks-ecosystem', 'ondo-tokenized-assets', 'remora-markets-tokenized-rstocks', 'prestocks-ecosystem']) {
  await sleep(7000);
  const m = await get(`${CG}/coins/markets?vs_currency=usd&category=${c}&per_page=250`);
  cats.push({ c, ids: m.map((x) => x.id) });
}
const fs = await import('node:fs');
fs.writeFileSync('data/discover.json', JSON.stringify({ out, cats }, null, 1));
console.log(out.length);
