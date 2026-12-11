// Finds a real wallet that holds several tokenized stocks, for the read-only portfolio demo:
// the owners of the largest accounts of the most-traded tokens, ranked by how many they hold.
//
//   node scripts/demo-owner.mjs   -> prints an address

import { readJson, rpc, sleep } from './lib.mjs';

const U = await readJson('data/universe.json', null);
const toks = U.stocks.flatMap((s) => s.tokens).filter((k) => k.pool).sort((a, b) => (b.v24 ?? 0) - (a.v24 ?? 0)).slice(0, 14);
const count = {};
for (const k of toks) {
  try {
    const big = await rpc('getTokenLargestAccounts', [k.mint]);
    const accs = big.value.slice(0, 20).map((a) => a.address);
    const infos = await rpc('getMultipleAccounts', [accs, { encoding: 'jsonParsed' }]);
    for (const a of infos.value) {
      const o = a?.data?.parsed?.info?.owner;
      if (o) count[o] = (count[o] ?? 0) + 1;
    }
  } catch (e) { console.error(k.sym, e.message); }
  await sleep(400);
}
// Owners that are programs (pools, vaults) are usually off-curve PDAs; keep wallets that hold 3+.
const ranked = Object.entries(count).filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]);
for (const [o] of ranked) {
  const acc = await rpc('getAccountInfo', [o, { encoding: 'base64' }]);
  // A plain wallet is owned by the System Program (or does not exist as an account at all).
  if (!acc.value || acc.value.owner === '11111111111111111111111111111111') { console.log(o); process.exit(0); }
}
console.log(ranked[0]?.[0] ?? '');
