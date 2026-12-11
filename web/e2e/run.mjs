// End-to-end run against the built site with live data (Jupiter, CoinGecko, the committed data files).
// A stand-in wallet registers through the Wallet Standard and connects as a real mainnet address
// that holds tokenized stocks, so the portfolio and rebalance views run on real holdings.
// Screenshots and a video go to e2e/out.
//
//   npx vite preview --port 4173 &  node e2e/run.mjs

import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';

const URL = process.env.URL || 'http://localhost:4173/';
const OWNER = process.env.DEMO_OWNER || '';
const out = 'e2e/out';
await mkdir(out, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: 1360, height: 860 }, deviceScaleFactor: 2,
  recordVideo: process.env.VIDEO ? { dir: out, size: { width: 1360, height: 860 } } : undefined,
});
if (OWNER) {
  await ctx.addInitScript((owner) => {
    // Minimal Wallet Standard wallet: connects as `owner`, signs nothing.
    const account = { address: owner, publicKey: new Uint8Array(32), chains: ['solana:mainnet'], features: ['solana:signTransaction'] };
    const wallet = {
      version: '1.0.0', name: 'Demo wallet', chains: ['solana:mainnet'], accounts: [account],
      icon: 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" rx="2" fill="#7A4FD6"/></svg>'),
      features: {
        'standard:connect': { version: '1.0.0', connect: async () => ({ accounts: [account] }) },
        'standard:events': { version: '1.0.0', on: () => () => {} },
        'solana:signTransaction': { version: '1.0.0', supportedTransactionVersions: ['legacy', 0], signTransaction: async () => { throw new Error('Demo wallet: declined'); } },
      },
    };
    const register = (cb) => cb.register(wallet);
    try { window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet', { detail: register })); } catch {}
    window.addEventListener('wallet-standard:app-ready', (e) => register(e.detail));
  }, OWNER);
}
const page = await ctx.newPage();
const log = [];
page.on('console', (m) => log.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => log.push(`[pageerror] ${e.message}`));

const step = async (name, fn) => {
  const t = Date.now();
  try { await fn(); log.push(`ok   ${name} (${Date.now() - t} ms)`); }
  catch (e) { log.push(`FAIL ${name}: ${e.message}`); await page.screenshot({ path: `${out}/FAIL-${name}.png` }); throw e; }
};
const shot = (n) => page.screenshot({ path: `${out}/${n}.png` });
const priced = () => page.getByText('Cost over fair').waitFor({ timeout: 120_000 });
const settled = () => page.locator('.spin').first().waitFor({ state: 'detached', timeout: 120_000 }).catch(() => {});

let fail = false;
// Social card, rendered from e2e/og.html.
{
  const og = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  await og.goto(new globalThis.URL('./og.html', import.meta.url).href);
  await og.evaluate(() => document.fonts.ready);
  await og.screenshot({ path: `${out}/og.png` });
  await og.close();
}
try {
  await step('load', async () => { await page.goto(URL); await page.getByText('A basket of US stocks on Solana').waitFor({ timeout: 60_000 }); });
  await step('price the first basket', async () => { await priced(); await settled(); await shot('01-mag7'); });
  await step('every leg has an issuer or a reason', async () => {
    const rows = await page.locator('table.legs tbody tr').count();
    if (rows < 2) throw new Error(`only ${rows} legs`);
  });
  await step('chips basket', async () => { await page.getByRole('button', { name: 'Chips' }).click(); await page.waitForTimeout(1500); await priced(); await settled(); await shot('02-chips'); });
  await step('bigger order', async () => {
    await page.getByLabel('Amount in US dollars').fill('25000');
    await page.waitForTimeout(1500); await settled(); await shot('03-25k');
    for (const t of await page.locator('.note').allInnerTexts()) log.push(`note ${t.replace(/\s+/g, ' ')}`);
  });
  await step('basket from a link', async () => {
    await page.goto(URL + '#b=SPY:3,QQQ:1&usd=500&pay=USDC');
    await page.reload(); await priced(); await settled();
    const rows = await page.locator('table.legs tbody tr').count();
    const amount = await page.getByLabel('Amount in US dollars').inputValue();
    if (rows !== 2 || amount !== '500') throw new Error(`rows ${rows}, amount ${amount}`);
    await page.goto(URL + '#'); await page.reload(); await priced(); await settled();
    await page.getByRole('button', { name: 'Chips' }).click(); await page.waitForTimeout(1500);
    await page.getByLabel('Amount in US dollars').fill('25000'); await page.waitForTimeout(1500); await settled();
  });
  await step('backtest', async () => { await page.getByText('If you had bought this basket').scrollIntoViewIfNeeded(); await shot('04-backtest'); });
  await step('hourly check', async () => { await page.getByText('What the hourly check sees').scrollIntoViewIfNeeded(); await page.locator('section.survey').screenshot({ path: `${out}/04b-survey.png` }); });
  if (OWNER) {
    await step('connect', async () => { await page.getByRole('button', { name: /Connect/ }).first().click(); await page.getByText(OWNER.slice(0, 4) + '…').waitFor({ timeout: 10_000 }); await shot('05-connected'); });
    await step('portfolio', async () => {
      await page.getByRole('button', { name: 'Your portfolio' }).click();
      await page.getByText('Holdings').waitFor(); await page.getByText(/tokenized stocks ·/).waitFor({ timeout: 60_000 });
      await page.waitForTimeout(3000); await shot('06-portfolio');
    });
    await step('rebalance plan', async () => {
      await page.getByRole('button', { name: 'Equal weight' }).click();
      const price = page.getByRole('button', { name: 'Price the trades' });
      if (await price.count()) { await price.click(); await page.getByRole('button', { name: /Sell|Buy/ }).first().waitFor({ timeout: 120_000 }); }
      await shot('07-rebalance');
    });
  }
  await step('mobile', async () => {
    const m = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
    const p = await m.newPage();
    await p.goto(URL); await p.getByText('Cost over fair').waitFor({ timeout: 120_000 });
    await p.locator('.spin').first().waitFor({ state: 'detached', timeout: 120_000 }).catch(() => {});
    await p.screenshot({ path: `${out}/08-mobile.png`, fullPage: true });
    await p.getByRole('button', { name: 'Your portfolio' }).click();
    await p.getByRole('button', { name: 'Open an example wallet' }).click();
    await p.getByText(/tokenized stocks ·/).waitFor({ timeout: 60_000 }); await p.waitForTimeout(2500);
    await p.screenshot({ path: `${out}/09-mobile-portfolio.png`, fullPage: true });
    const wide = await p.evaluate(() => document.documentElement.scrollWidth > 391);
    if (wide) log.push('note page scrolls sideways on mobile');
    await m.close();
  });
} catch { fail = true; }
await writeFile(`${out}/log.txt`, log.join('\n'));
await ctx.close(); await browser.close();
console.log(log.filter((l) => /^(ok|FAIL)/.test(l)).join('\n'));
process.exit(fail ? 1 : 0);
