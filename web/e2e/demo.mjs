// Records the demo video against the built site with live data. Captions are drawn on the page;
// frames come from Chrome's screencast (sharp JPEGs with timestamps) and are assembled by
// e2e/assemble.sh. The stand-in wallet is a real mainnet address (read-only): it opens the
// approval and then declines, so nothing is ever signed.
//
//   npx vite preview --port 4173 &  node e2e/demo.mjs && sh e2e/assemble.sh

import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';

const SITE = process.env.URL || 'http://localhost:4173/';
const OWNER = process.env.DEMO_OWNER || 'CckkBNtGaSb61k4y1uzG7WFgerhExf7b82Z8NU4ipFX4';
const out = 'e2e/demo';
await mkdir(`${out}/frames`, { recursive: true });

const W = 1600, H = 750; // page frames come out at 1920×900; captions get their own 180 px band below
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1.2 });
await ctx.addInitScript((owner) => {
  const account = { address: owner, publicKey: new Uint8Array(32), chains: ['solana:mainnet'], features: ['solana:signTransaction'] };
  const wallet = {
    version: '1.0.0', name: 'Demo wallet', chains: ['solana:mainnet'], accounts: [account],
    icon: 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" rx="2" fill="#7A4FD6"/></svg>'),
    features: {
      'standard:connect': { version: '1.0.0', connect: async () => ({ accounts: [account] }) },
      'standard:events': { version: '1.0.0', on: () => () => {} },
      'solana:signTransaction': {
        version: '1.0.0', supportedTransactionVersions: ['legacy', 0],
        signTransaction: async (...inputs) => {
          window.__signRequests = inputs.length;
          await new Promise((r) => setTimeout(r, 4500));
          throw new Error('Demo wallet: declined');
        },
      },
    },
  };
  const register = (cb) => cb.register(wallet);
  try { window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet', { detail: register })); } catch {}
  window.addEventListener('wallet-standard:app-ready', (e) => register(e.detail));
}, OWNER);

const page = await ctx.newPage();
const log = [];
page.on('pageerror', (e) => log.push(`[pageerror] ${e.message}`));

// Screencast.
const cdp = await ctx.newCDPSession(page);
const frames = [];
cdp.on('Page.screencastFrame', async ({ data, sessionId }) => {
  const i = frames.length;
  frames.push(Date.now() / 1000);
  writeFile(`${out}/frames/${String(i).padStart(5, '0')}.jpg`, Buffer.from(data, 'base64'));
  await cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
});

// Caption bar and highlight ring, drawn in the page.
const OVERLAY = `
  .demo-ring{outline:4px solid #E2A229 !important;outline-offset:4px;border-radius:10px;transition:outline-color .2s}
  #demo-card{position:fixed;inset:0;z-index:100000;background:#EDF0F4;display:grid;place-items:center;text-align:center;color:#0E1726}
  #demo-card h1{font:700 76px/1.02 'IBM Plex Sans Condensed',sans-serif;letter-spacing:-.02em;margin:0 0 22px;max-width:1100px}
  #demo-card p{font:500 30px/1.4 'IBM Plex Sans',sans-serif;color:#3A4659;margin:0}
  #demo-card .m{display:inline-flex;gap:14px;align-items:center;font:700 40px/1 'IBM Plex Sans Condensed';margin-bottom:36px}
  #demo-card svg{width:56px;height:56px}
`;
const MARK = '<svg viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0E1726"/><rect x="10" y="24" width="16" height="16" rx="3" fill="#2F6FED"/><rect x="28" y="24" width="11" height="16" rx="3" fill="#1C9A6C"/><rect x="41" y="24" width="7" height="16" rx="3" fill="#E2A229"/><rect x="50" y="24" width="4" height="16" rx="2" fill="#E0533D"/></svg>';
const setup = () => page.addStyleTag({ content: OVERLAY });
const captions = []; // [wall-clock seconds, html | null]
const cap = async (html) => { captions.push([Date.now() / 1000, html ?? null]); };
const ring = (sel) => page.evaluate((s) => {
  document.querySelectorAll('.demo-ring').forEach((e) => e.classList.remove('demo-ring'));
  if (s) document.querySelector(s)?.classList.add('demo-ring');
}, sel);
const card = (html) => page.evaluate((h) => {
  let el = document.getElementById('demo-card');
  if (!h) { el?.remove(); return; }
  if (!el) { el = document.createElement('div'); el.id = 'demo-card'; document.body.appendChild(el); }
  el.innerHTML = h;
}, html);
const wait = (ms) => page.waitForTimeout(ms);
const scrollTo = (sel, block = 'center') => page.evaluate(([s, b]) => document.querySelector(s)?.scrollIntoView({ behavior: 'smooth', block: b }), [sel, block]);
const priced = () => page.getByText('Cost over fair').waitFor({ timeout: 120_000 });
const settled = () => page.locator('.spin').first().waitFor({ state: 'detached', timeout: 120_000 }).catch(() => {});

// Load and price before recording, so the video opens on a live page.
await page.goto(SITE);
await page.getByText('A basket of US stocks on Solana').waitFor({ timeout: 60_000 });
await setup();
await card(`<div><div class="m">${MARK}Allot</div><h1>A basket of US stocks on Solana, at fair prices.</h1><p>Cheapest issuer for every stock · checked against CoinGecko · one signature</p></div>`);
await priced(); await settled();

await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 });
const t0 = Date.now();
const mark = (name) => log.push(`${((Date.now() - t0) / 1000).toFixed(1)}s ${name}`);

mark('title'); await cap('Built for the CoinGecko × Superteam <b>Long Tail</b> hackathon · Trading &amp; Financial Markets'); await wait(4500); await card(null);

mark('problem');
await cap('250+ US stocks trade on Solana, but each comes from <b>3–4 issuers</b> with their own price. Which token is the cheap one?');
await wait(6500);

mark('basket');
await ring('.alloc'); await cap('Pick a basket and weights. Here: the Magnificent 7, <b>$1,000</b>.'); await wait(5000);
await ring('table.legs');
await scrollTo('table.legs', 'start'); await wait(800);
await cap('Every stock is quoted on <b>every issuer</b> through Jupiter. The cheapest price per share wins, dividend multipliers included.');
await wait(7500);
await cap('Each price is compared with <b>CoinGecko\'s</b> price for the stock. Green: within 0.5%.');
await wait(6000);

mark('order');
await ring('.cost'); await cap('The whole order: what you spend, what it is worth at CoinGecko prices, and the <b>cost over fair</b>.');
await wait(7000);

mark('bigger');
await ring(null); await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' })); await wait(600);
await page.getByRole('button', { name: 'Chips' }).click();
const amount = page.getByLabel('Amount in US dollars');
await amount.click(); await amount.fill(''); await amount.pressSequentially('50000', { delay: 120 });
await cap('Bigger order, thinner stocks: <b>$50,000</b> of chip makers.');
await wait(2500); await settled(); await wait(1500);
const held = await page.locator('.note.stop').count();
log.push(`held back at 50k: ${held}`);
await ring('.cost');
await cap(held
  ? 'Legs that would cost more than <b>1.5% over CoinGecko</b> or move their pool more than 1% are held back, with the reason. That money stays in your wallet.'
  : 'Every leg passes the guard: under <b>1.5% over CoinGecko</b> and under 1% price impact. Anything worse would be held back, with the reason.');
await wait(8000);

mark('backtest');
await ring(null);
if (await page.getByText('If you had bought this basket').count()) {
  await scrollTo('#bt-h', 'start'); await wait(900);
  await cap('A one-year back-test against SPY, from <b>CoinGecko daily closes</b>.');
  await wait(6500);
}

mark('survey');
if (await page.getByText('What the hourly check sees').count()) {
  await scrollTo('#sv-h', 'start'); await wait(900); await ring('.survey');
  await cap('Every hour a job quotes <b>every token</b> on Jupiter against CoinGecko: what a $100 trade really costs, and how much the issuer choice matters.');
  await wait(7500); await ring(null);
}

mark('buy');
await cap('Buying: the Magnificent 7 for <b>$150</b>, from a real mainnet wallet that holds $200 USDC.');
await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' })); await wait(500);
await page.getByRole('button', { name: 'Magnificent 7' }).click();
await amount.click(); await amount.fill(''); await amount.pressSequentially('150', { delay: 120 });
await wait(1500); await settled(); await wait(800);
await page.getByRole('button', { name: /Connect/ }).first().click();
await wait(1200);
await ring('.order .btn.primary.big, .btn.primary.big');
await cap('Connect any Solana wallet. All seven buys go to the wallet as <b>one approval</b>.');
await wait(3500);
await cap('Fresh quotes, re-checked against CoinGecko, then <b>every transaction in one prompt</b>. (This demo wallet declines; a real one sends them through Jupiter.)');
await page.getByRole('button', { name: /^Buy \d/ }).click();
await page.waitForFunction(() => window.__signRequests, null, { timeout: 20_000 }).catch(() => {});
const n = await page.evaluate(() => window.__signRequests ?? 0);
log.push(`sign requests: ${n}`);
await wait(7000);

mark('portfolio');
await ring(null); await cap(null);
await page.getByRole('button', { name: 'Your portfolio' }).click();
await page.getByText(/tokenized stocks ·/).waitFor({ timeout: 60_000 }); await wait(2500);
await cap('Your portfolio: every tokenized stock in the wallet, at CoinGecko prices, and how far it <b>drifted</b> from your basket.');
await wait(7000);
const price = page.getByRole('button', { name: 'Price the trades' });
if (await price.count()) {
  await price.click();
  await cap('One click prices the trades that bring it back to the basket: <b>sells first</b>, then buys with what they raise.');
  await wait(2500);
  await page.getByRole('button', { name: /^\d · (Sell|Buy) \d/ }).first().waitFor({ timeout: 120_000 }).catch(() => {});
  await ring('aside'); await wait(5500);
}

mark('end');
await cap('Prices and history from the <b>CoinGecko API</b> · swaps through <b>Jupiter</b> on Solana'); await ring(null);
await card(`<div><div class="m">${MARK}Allot</div><h1>gyfps.github.io/allot</h1><p>Prices and history: CoinGecko API · Swaps: Jupiter · Open source: github.com/gyfps/allot</p></div>`);
await wait(5000);
mark('done');

const stop = Date.now() / 1000;
await cdp.send('Page.stopScreencast');
await wait(300);
// ffmpeg concat list: each frame lasts until the next one; the last until the recording stopped.
const lines = [];
for (let i = 0; i < frames.length; i++) {
  const d = (i + 1 < frames.length ? frames[i + 1] : stop) - frames[i];
  lines.push(`file 'frames/${String(i).padStart(5, '0')}.jpg'`, `duration ${Math.max(d, 0.001).toFixed(4)}`);
}
lines.push(`file 'frames/${String(frames.length - 1).padStart(5, '0')}.jpg'`);
await writeFile(`${out}/frames.txt`, lines.join('\n'));

// Caption band: one 1920×180 image per caption, rendered with the app's fonts, timed like the frames.
await mkdir(`${out}/caps`, { recursive: true });
const band = await browser.newPage({ viewport: { width: 1920, height: 180 }, deviceScaleFactor: 1 });
await band.setContent(`<html><head><link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@500;600&display=block" rel="stylesheet"><style>
  html,body{margin:0;width:1920px;height:180px;background:#0E1726;overflow:hidden}
  div{height:180px;display:flex;align-items:center;justify-content:center;padding:0 160px;box-sizing:border-box}
  span{display:block;text-align:center;color:#fff;font:500 38px/1.3 'IBM Plex Sans',sans-serif;text-wrap:balance}
  b{color:#7EE0B5;font-weight:600}
</style></head><body><div><span id="c"></span></div></body></html>`);
await band.evaluate(() => document.fonts.ready);
const t0c = frames[0] ?? stop;
const capLines = [];
// A caption set just before the first frame arrived counts from the first frame.
const before = captions.filter(([t]) => t < t0c).at(-1);
const timeline = [[t0c, before ? before[1] : null], ...captions.filter(([t]) => t >= t0c), [stop, null]];
for (let i = 0; i < timeline.length - 1; i++) {
  const [t, html] = timeline[i];
  const d = timeline[i + 1][0] - t;
  if (d <= 0) continue;
  await band.evaluate((h) => { document.getElementById('c').innerHTML = h ?? ''; }, html);
  const f = `caps/${String(i).padStart(3, '0')}.png`;
  await band.screenshot({ path: `${out}/${f}` });
  capLines.push(`file '${f}'`, `duration ${d.toFixed(4)}`);
}
capLines.push(capLines.at(-2));
await writeFile(`${out}/caps.txt`, capLines.join('\n'));
await writeFile(`${out}/log.txt`, log.join('\n'));
console.log(log.join('\n'));
await ctx.close(); await browser.close();
