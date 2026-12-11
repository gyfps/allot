import { useEffect, useMemo, useState } from 'react';
import type { Wallet } from '@wallet-standard/base';
import { drift, normalize, rawFor, rebalance, shares as sharesOf, type Guard, type Holding, type Trade, type Weights } from '../lib/basket';
import { execute, holdings as loadHoldings, impactPct, order, USDC, type Holdings } from '../lib/jupiter';
import { livePrices } from '../lib/data';
import { pool, priceLeg, refPrice } from '../lib/pricing';
import type { Stock, Token, Universe } from '../lib/types';
import { b64ToBytes, bytesToB64, signAll, type Connected } from '../lib/wallet';
import { COLORS, pctBps, tone, usd } from '../lib/format';

interface Position { stock: Stock; token: Token; raw: bigint; shares: number; value: number }
interface Step { trade: Trade; stock: Stock; token?: Token; raw?: bigint; quoteUsd?: number; bps?: number | null; error?: string; status?: string; sig?: string }

/** A real wallet with ~16 tokenized stocks (found through Jupiter's holder lists), for a read-only look. */
export const EXAMPLE = 'CckkBNtGaSb61k4y1uzG7WFgerhExf7b82Z8NU4ipFX4';

export function Portfolio({ U, wallet, wallets, onConnect, target, guard }: {
  U: Universe; wallet: Connected | null; wallets: Wallet[]; onConnect: (w: Wallet) => void; target: Weights; guard: Guard;
}) {
  const [H, setH] = useState<Holdings | null>(null);
  const [refs, setRefs] = useState<Record<string, number>>({});
  const [err, setErr] = useState<string | null>(null);
  const [mode, setMode] = useState<'basket' | 'equal'>('basket');
  const [cash, setCash] = useState(0);
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [watch, setWatch] = useState('');
  const [watchInput, setWatchInput] = useState('');
  const owner = wallet?.address ?? (watch || null);

  const tokenOf = useMemo(() => {
    const m: Record<string, { stock: Stock; token: Token }> = {};
    for (const s of U.stocks) for (const k of s.tokens) m[k.mint] = { stock: s, token: k };
    return m;
  }, [U]);

  async function refresh() {
    if (!owner) return;
    setErr(null);
    try {
      const h = await loadHoldings(owner);
      setH(h);
      const ids = Object.keys(h.tokens).filter((m) => tokenOf[m]).flatMap((m) => tokenOf[m].stock.tokens.map((k) => k.id));
      if (ids.length) setRefs(await livePrices([...new Set(ids)]).catch(() => ({})));
    } catch (e) { setErr((e as Error).message); }
  }
  useEffect(() => { setH(null); setSteps(null); refresh(); }, [owner]); // eslint-disable-line react-hooks/exhaustive-deps

  // Same per-share CoinGecko reference as the order panel (CoinGecko units and stale markets handled).
  const refOf = (s: Stock) => refPrice(s, refs) ?? 0;

  const positions: Position[] = useMemo(() => {
    if (!H) return [];
    return Object.entries(H.tokens).filter(([m, v]) => tokenOf[m] && v.raw > 0n).map(([m, v]) => {
      const { stock, token } = tokenOf[m];
      const sh = sharesOf(v.raw, token);
      return { stock, token, raw: v.raw, shares: sh, value: sh * refOf(stock) };
    }).sort((a, b) => b.value - a.value);
  }, [H, refs]); // eslint-disable-line react-hooks/exhaustive-deps

  const usdc = H?.tokens[USDC]?.ui ?? 0;
  const hold: Holding[] = positions.map((p) => ({ t: p.stock.t, usd: p.value }));
  const goal: Weights = mode === 'basket' ? normalize(target) : normalize(Object.fromEntries(hold.map((h) => [h.t, 1])));
  const total = hold.reduce((s, h) => s + h.usd, 0);
  const d = drift(hold, goal);
  const plan = rebalance(hold, goal, Math.min(cash, usdc));
  const tickers = [...new Set([...hold.map((h) => h.t), ...Object.keys(goal)])];
  const byT = Object.fromEntries(U.stocks.map((s) => [s.t, s]));

  async function pricePlan() {
    setBusy('pricing'); setErr(null);
    const out: (Step | undefined)[] = new Array(plan.length);
    const show = () => setSteps(out.filter((x): x is Step => !!x));
    // Two at a time; each trade is quoted against the live CoinGecko reference.
    await pool(plan, 2, async (trade, i) => {
      const stock = byT[trade.t];
      const ref = refOf(stock);
      if (trade.side === 'sell') {
        const pos = positions.filter((p) => p.stock.t === trade.t).sort((a, b) => b.value - a.value)[0];
        if (!pos) { out[i] = { trade, stock, error: 'not held' }; show(); return; }
        let raw = rawFor(trade.usd / ref, pos.token);
        if (raw > pos.raw || trade.usd >= pos.value * 0.995) raw = pos.raw;
        try {
          const o = await order(pos.token.mint, USDC, raw);
          const got = Number(o.outAmount) / 1e6;
          const worth = sharesOf(raw, pos.token) * ref;
          out[i] = { trade, stock, token: pos.token, raw, quoteUsd: got, bps: (1 - got / worth) * 10_000 };
        } catch (e) { out[i] = { trade, stock, token: pos.token, raw, error: (e as Error).message }; }
      } else {
        const leg = await priceLeg(stock, trade.usd, ref, 'USDC', null, guard);
        out[i] = leg.best && leg.verdict.ok
          ? { trade, stock, token: leg.best.token, quoteUsd: trade.usd, bps: leg.best.premiumBps }
          : { trade, stock, error: leg.verdict.ok ? 'no route' : leg.verdict.why };
      }
      show();
    });
    setBusy(null);
  }

  async function run(side: 'sell' | 'buy') {
    if (!wallet || !steps) return;
    const todo = steps.filter((s) => s.trade.side === side && s.token && !s.error && s.status !== 'done');
    if (!todo.length) return;
    setBusy(side === 'sell' ? 'selling' : 'buying'); setErr(null);
    try {
      const orders = await Promise.all(todo.map((s) =>
        side === 'sell' ? order(s.token!.mint, USDC, s.raw!, wallet.address) : order(USDC, s.token!.mint, BigInt(Math.floor(s.trade.usd * 1e6)), wallet.address)));
      const bad = orders.findIndex((o) => !o.transaction);
      if (bad >= 0) throw new Error(`No transaction for ${todo[bad].stock.t}: is the balance there?`);
      void impactPct;
      const signed = await signAll(wallet, orders.map((o) => b64ToBytes(o.transaction!)));
      for (let i = 0; i < todo.length; i++) {
        const r = await execute(bytesToB64(signed[i]), orders[i].requestId);
        todo[i].status = r.status === 'Success' ? 'done' : `failed: ${r.error ?? r.code}`;
        todo[i].sig = r.signature;
        setSteps([...steps]);
      }
      await refresh();
    } catch (e) {
      setErr(/reject|denied|cancel/i.test((e as Error).message) ? 'You declined in the wallet. Nothing was sent.' : (e as Error).message);
    }
    setBusy(null);
  }

  if (!owner) {
    return (
      <section className="panel"><div className="body">
        <h1 className="lede">Your tokenized stocks, against your plan.</h1>
        <p className="sub">Connect a wallet to see every tokenized stock it holds (xStocks, Backpack and Ondo, scaled-UI multipliers applied), what each is worth at CoinGecko prices, how far the mix has drifted from your basket, and the trades that bring it back.</p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <button className="btn primary" disabled={!wallets.length} onClick={() => wallets[0] && onConnect(wallets[0])}>
            {wallets.length ? 'Connect wallet' : 'Install a Solana wallet'}
          </button>
          <span className="muted small">or look at any wallet, read-only:</span>
          <form style={{ display: 'flex', gap: 6, flex: 1, minWidth: 280 }} onSubmit={(e) => { e.preventDefault(); if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(watchInput.trim())) setWatch(watchInput.trim()); }}>
            <input className="weight" style={{ width: '100%', textAlign: 'left' }} placeholder="Solana address" value={watchInput} onChange={(e) => setWatchInput(e.target.value)} aria-label="Solana address to look at" />
            <button className="btn" type="submit">Look</button>
          </form>
        </div>
        <p className="muted small" style={{ marginTop: 14 }}>
          No tokenized stocks yet? <button className="link" onClick={() => { setWatchInput(EXAMPLE); setWatch(EXAMPLE); }}>Open an example wallet</button>, a real
          Solana wallet that holds a dozen of them, read-only.
        </p>
      </div></section>
    );
  }

  const sells = steps?.filter((s) => s.trade.side === 'sell') ?? [];
  const buys = steps?.filter((s) => s.trade.side === 'buy') ?? [];
  const ready = (xs: Step[]) => xs.filter((s) => s.token && !s.error).length;
  return (
    <div className="grid">
      <section className="panel">
        <header>
          <h2>Holdings{!wallet && <> · <span className="muted">read-only {owner.slice(0, 4)}…{owner.slice(-4)}</span> <button className="btn ghost small" onClick={() => setWatch('')}>change</button></>}</h2>
          <p>{hold.length ? new Set(hold.map((x) => x.t)).size : 0} tokenized stocks{positions.length > new Set(hold.map((x) => x.t)).size ? ` (${positions.length} tokens)` : ''} · {usd(total)} at CoinGecko prices · {usd(usdc)} USDC</p>
        </header>
        <div className="body">
          {err && <div className="note stop">{err}</div>}
          {!H && <div className="muted">Reading the wallet…</div>}
          {H && !positions.length && <div className="note plain">No tokenized stocks in this wallet yet. Build a basket to buy some.</div>}
          {positions.length > 0 && (
            <>
              <div className="alloc" style={{ marginBottom: 6 }}>
                {positions.map((p, i) => (
                  <div key={p.token.mint} className="seg" style={{ flexGrow: p.value || 0.001, flexBasis: 0, background: COLORS[i % COLORS.length] }}>
                    <b>{p.stock.t}</b><small>{((p.value / total) * 100).toFixed(1)}%</small>
                  </div>
                ))}
              </div>
              <table className="legs">
                <thead><tr><th>Stock</th><th>Token</th><th className="num">Shares</th><th className="num">Value</th><th className="num">Now</th><th className="num">Target</th><th className="num">Drift</th></tr></thead>
                <tbody>
                  {tickers.map((t) => {
                    const ps = positions.filter((p) => p.stock.t === t);
                    const v = ps.reduce((s, p) => s + p.value, 0);
                    return (
                      <tr key={t}>
                        <td><b>{t}</b><div className="muted small">{byT[t]?.name}</div></td>
                        <td className="small">{ps.map((p) => p.token.sym).join(', ') || <span className="muted">—</span>}</td>
                        <td className="num">{ps.length ? ps.reduce((s, p) => s + p.shares, 0).toFixed(4) : '—'}</td>
                        <td className="num">{usd(v)}</td>
                        <td className="num">{total ? ((v / total) * 100).toFixed(1) : '0.0'}%</td>
                        <td className="num">{((goal[t] ?? 0) * 100).toFixed(1)}%</td>
                        <td className="num"><span className={`pill ${Math.abs(d[t] ?? 0) > 2 ? 'warn' : 'fair'}`}>{(d[t] ?? 0) > 0 ? '+' : ''}{(d[t] ?? 0).toFixed(1)} pts</span></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </>
          )}
        </div>
      </section>

      <aside className="panel sticky">
        <header><h2>Rebalance</h2><p>Sells first, then buys with the proceeds. Positions within 2 points of target are left alone.</p></header>
        <div className="body">
          <div className="field">
            <span>Target</span>
            <div className="seg-ctl" role="group" aria-label="Target">
              <button aria-pressed={mode === 'basket'} onClick={() => { setMode('basket'); setSteps(null); }}>My basket</button>
              <button aria-pressed={mode === 'equal'} onClick={() => { setMode('equal'); setSteps(null); }}>Equal weight</button>
            </div>
          </div>
          <label className="field">
            <span>New money from USDC (you have {usd(usdc)})</span>
            <div className="amount"><b>$</b><input inputMode="decimal" value={cash || ''} onChange={(e) => { setCash(Math.max(0, Number(e.target.value) || 0)); setSteps(null); }} /></div>
          </label>
          {plan.length === 0 ? <div className="note fair">On target. Nothing to trade.</div> : (
            <>
              <ul className="receipt">
                {plan.map((t) => {
                  const s = steps?.find((x) => x.trade.t === t.t && x.trade.side === t.side);
                  return (
                    <li key={t.side + t.t}>
                      <span><b style={{ color: t.side === 'sell' ? 'var(--stop)' : 'var(--fair)' }}>{t.side === 'sell' ? 'Sell' : 'Buy'}</b> {t.t}</span>
                      <span className="small">
                        {usd(t.usd)}
                        {s?.bps != null && <> <span className={`pill ${tone(s.bps)}`}>{pctBps(s.bps)}</span></>}
                        {s?.error && <span style={{ color: 'var(--stop)' }}> {s.error}</span>}
                        {s?.status && <> · {s.status === 'done' ? <a href={`https://solscan.io/tx/${s.sig}`} target="_blank" rel="noreferrer">done</a> : s.status}</>}
                      </span>
                    </li>
                  );
                })}
              </ul>
              {(!steps || busy === 'pricing') && <button className="btn big" style={{ marginTop: 12 }} disabled={!!busy} onClick={pricePlan}>{busy === 'pricing' ? `Pricing ${steps?.length ?? 0} of ${plan.length}…` : 'Price the trades'}</button>}
              {steps && !wallet && <div className="note plain" style={{ marginTop: 12 }}>Read-only: connect this wallet to send the trades.</div>}
              {steps && busy !== 'pricing' && wallet && sells.length > 0 && <button className="btn primary big" style={{ marginTop: 12 }} disabled={!!busy || sells.every((s) => s.status === 'done')} onClick={() => run('sell')}>{busy === 'selling' ? 'Approve in your wallet…' : `1 · Sell ${ready(sells)}`}</button>}
              {steps && busy !== 'pricing' && wallet && buys.length > 0 && <button className="btn primary big" style={{ marginTop: 8 }} disabled={!!busy || (sells.length > 0 && !sells.every((s) => s.status === 'done'))} onClick={() => run('buy')}>{busy === 'buying' ? 'Approve in your wallet…' : `${sells.length ? '2' : '1'} · Buy ${ready(buys)}`}</button>}
              <p className="muted small">Each pill is what the trade costs against CoinGecko's price: the premium paid on a buy, the discount taken on a sell.</p>
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
