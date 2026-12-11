// Shared helpers for the data jobs: CoinGecko (keyed or keyless), GeckoTerminal, Jupiter, Solana RPC.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

try {
  for (const line of (await readFile('.env', 'utf8')).split('\n')) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
} catch {}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KEY = (process.env.COINGECKO_API_KEY || '').trim();

// The key may be a paid (Pro) or a free (Demo) one: /ping tells which; without one, the keyless API.
async function pickPlan() {
  const plans = [
    { name: 'pro', base: 'https://pro-api.coingecko.com/api/v3', header: 'x-cg-pro-api-key', pace: 250 },
    { name: 'demo', base: 'https://api.coingecko.com/api/v3', header: 'x-cg-demo-api-key', pace: 2100 },
  ];
  if (KEY) {
    for (const p of plans) {
      const r = await fetch(`${p.base}/ping`, { headers: { [p.header]: KEY } }).catch(() => null);
      if (r?.ok) return p;
    }
    console.warn('COINGECKO_API_KEY not accepted; using the keyless API');
  }
  return { name: 'keyless', base: 'https://api.coingecko.com/api/v3', header: null, pace: 6500 };
}
export const PLAN = await pickPlan();
console.log(`CoinGecko API: ${PLAN.name}`);

let lastCg = 0;
/** GET with retries; CoinGecko calls are paced to the plan's rate limit. */
export async function get(url, { tries = 6 } = {}) {
  const isCg = url.startsWith(PLAN.base);
  const isGt = url.startsWith('https://api.geckoterminal.com');
  for (let i = 0; i < tries; i++) {
    if (isCg) {
      const wait = lastCg + PLAN.pace - Date.now();
      if (wait > 0) await sleep(wait);
      lastCg = Date.now();
    }
    const res = await fetch(url, { headers: { accept: 'application/json', ...(isCg && PLAN.header ? { [PLAN.header]: KEY } : {}) } })
      .catch((e) => ({ ok: false, status: 0, e }));
    if (res.ok) return res.json();
    if (res.status === 400 || res.status === 404) throw new Error(`${res.status} ${url.slice(0, 100)}`);
    const wait = res.status === 429 ? (isGt ? 30_000 : 20_000) * (i + 1) : 2_000 * (i + 1);
    console.warn(`  ${res.status} ${url.slice(0, 100)} – retry in ${wait / 1000}s`);
    await sleep(wait);
  }
  throw new Error(`failed: ${url.slice(0, 120)}`);
}

export const CG = PLAN.base;
// On-chain data: through the keyed CoinGecko API when there is a key (same data, higher limits),
// otherwise GeckoTerminal's public API.
export const GT = PLAN.name === 'keyless' ? 'https://api.geckoterminal.com/api/v2' : `${PLAN.base}/onchain`;
export const JUP = 'https://lite-api.jup.ag/ultra/v1';
export const RPC = process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';
export const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

export async function rpc(method, params) {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).catch(() => null);
    if (r?.ok) {
      const j = await r.json();
      if (!j.error) return j.result;
      console.warn('  rpc', j.error.message);
    }
    await sleep(2000 * (i + 1));
  }
  throw new Error(`rpc ${method} failed`);
}

export async function readJson(path, fallback) {
  try { return JSON.parse(await readFile(path, 'utf8')); } catch { return fallback; }
}

export async function writeJson(path, data) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(data));
}

export const round = (x, sig = 6) => (x == null || !Number.isFinite(x) ? null : Number(x.toPrecision(sig)));
export const median = (xs) => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
