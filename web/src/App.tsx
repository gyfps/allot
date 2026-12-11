import { useEffect, useMemo, useRef, useState } from 'react';
import type { Wallet } from '@wallet-standard/base';
import {
  backtest, DEFAULT_GUARD, equalWeights, maxDrawdown, normalize, PRESETS, splitAmount, summarize, tradable, canTrade, rfqOnly,
  type Guard, type Weights,
} from './lib/basket';
import { loadHistory, loadPremiums, loadUniverse, livePrices, priceAge } from './lib/data';
import { ago, COLORS, pct, pctBps, tone, usd, usdShort } from './lib/format';
import { basketSessionCost } from './lib/insight';
import { pool, priceLeg, refPrice, type Leg, type Pay } from './lib/pricing';
import { nextOpen, session, SESSION_LABEL, isRegular } from './lib/session';
import { summarizeSurvey } from './lib/survey';
import type { History, Premiums, Stock, Universe } from './lib/types';
import { connect, disconnect, onWallets, short, type Connected } from './lib/wallet';
import { LineChart } from './ui/Chart';
import { Portfolio } from './ui/Portfolio';
import { BuyPanel } from './ui/Buy';

type Tab = 'build' | 'portfolio';

export default function App() {
  const [U, setU] = useState<Universe | null>(null);
  const [P, setP] = useState<Premiums | null>(null);
  const [H, setH] = useState<History | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('build');

  const [preset, setPreset] = useState('mag7');
  const [weights, setWeights] = useState<Weights>({});
  const [amount, setAmount] = useState(1000);
  const [pay, setPay] = useState<Pay>('USDC');
  const [guard, setGuard] = useState<Guard>(DEFAULT_GUARD);

  const [refs, setRefs] = useState<Record<string, number>>({});
  const [legs, setLegs] = useState<Leg[] | null>(null);
  const [pricing, setPricing] = useState(false);
  const [priceErr, setPriceErr] = useState<string | null>(null);
  const [pricedAt, setPricedAt] = useState<number | null>(null);

  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [wallet, setWallet] = useState<Connected | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [copied, setCopied] = useState(false);
  const copyLink = async () => {
    try { await navigator.clipboard.writeText(location.href); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* clipboard blocked */ }
  };

  useEffect(() => {
    loadUniverse().then(setU).catch((e) => setLoadErr(String(e.message ?? e)));
    loadPremiums().then(setP).catch(() => {});
    loadHistory().then(setH).catch(() => {});
    const t = setInterval(() => setNow(new Date()), 30_000);
    const off = onWallets(setWallets);
    return () => { clearInterval(t); off(); };
  }, []);

  const byT = useMemo(() => Object.fromEntries((U?.stocks ?? []).map((s) => [s.t, s])), [U]);
  const presets = useMemo(() => PRESETS.map((p) => ({ ...p, tickers: p.tickers.filter((t) => byT[t] && tradable(byT[t]).length) })).filter((p) => p.tickers.length >= 2), [byT]);

  // First load: a basket from the link (#b=AAPL:2,MSFT:1&usd=500&pay=SOL), else the first preset.
  useEffect(() => {
    if (!U || Object.keys(weights).length || !presets.length) return;
    const link = readLink(byT);
    if (link) {
      setWeights(link.weights); setPreset('');
      if (link.usd) setAmount(link.usd);
      if (link.pay) setPay(link.pay);
      return;
    }
    setWeights(scaled(equalWeights(presets[0].tickers)));
  }, [U, presets]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the link in step with the basket, so it can be shared or bookmarked.
  useEffect(() => {
    if (!Object.keys(weights).length) return;
    const b = Object.entries(weights).map(([t, w]) => `${t}:${+w.toFixed(2)}`).join(',');
    history.replaceState(null, '', `#b=${b}&usd=${amount}&pay=${pay}`);
  }, [weights, amount, pay]);

  const tickers = Object.keys(weights).filter((t) => byT[t]);
  const norm = useMemo(() => normalize(Object.fromEntries(tickers.map((t) => [t, weights[t]]))), [weights, tickers.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const color = (t: string) => COLORS[Math.max(0, tickers.indexOf(t)) % COLORS.length];
  const sess = session(now);

  // Live CoinGecko reference for a stock: median of its issuers' prices, like the data job.
  const ref = (s: Stock, live: Record<string, number> = refs) => refPrice(s, live);

  // Age of the reference: CoinGecko's newest update among the stock's tokens; without live prices,
  // the data job's snapshot.
  const ageOf = (s: Stock) => {
    const a = priceAge(s.tokens.map((k) => k.id));
    return Number.isFinite(a) ? a : U ? Date.now() - Date.parse(U.priced ?? U.updated) : 0;
  };

  // Re-price whenever the basket, amount or currency changes (debounced; the previous run is cancelled).
  const run = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!U || !tickers.length || !(amount > 0)) { setLegs(null); return; }
    const ctl = new AbortController();
    run.current?.abort(); run.current = ctl;
    const t = setTimeout(async () => {
      setPricing(true); setPriceErr(null);
      try {
        const ids = tickers.flatMap((t) => byT[t].tokens.map((k) => k.id));
        const live = await livePrices([...ids, 'solana']).catch(() => ({} as Record<string, number>));
        if (ctl.signal.aborted) return;
        setRefs((r) => ({ ...r, ...live }));
        const sol = live.solana ?? U.sol;
        const split = splitAmount(amount, norm);
        const out: Leg[] = [];
        await pool(tickers, 2, async (t) => {
          const s = byT[t];
          const leg = await priceLeg(s, split[t], ref(s, live), pay, sol, guard, ctl.signal, ageOf(s));
          if (ctl.signal.aborted) return;
          out.push(leg);
          setLegs(tickers.map((x) => out.find((l) => l.stock.t === x)).filter((l): l is Leg => !!l));
        });
        // Legs Jupiter did not answer for (rate limit, network): try them again, twice at most.
        const busy = (l: Leg) => !l.best && l.errors.length > 0 && l.errors.every((e) => /Jupiter (429|5\d\d)|fetch|network/i.test(e.error));
        for (let round = 0; round < 2 && !ctl.signal.aborted && out.some(busy); round++) {
          await new Promise((r) => setTimeout(r, 4000));
          for (const l of out.filter(busy)) {
            if (ctl.signal.aborted) return;
            const again = await priceLeg(l.stock, l.usd, l.ref, pay, sol, guard, ctl.signal, ageOf(l.stock));
            out[out.indexOf(l)] = again;
            setLegs(tickers.map((x) => out.find((y) => y.stock.t === x)).filter((y): y is Leg => !!y));
          }
        }
        if (ctl.signal.aborted) return;
        setPricedAt(Date.now());
      } catch (e) {
        if (!ctl.signal.aborted) setPriceErr((e as Error).message);
      } finally {
        if (!ctl.signal.aborted) setPricing(false);
      }
    }, 700);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [U, JSON.stringify(norm), amount, pay, guard]); // eslint-disable-line react-hooks/exhaustive-deps

  const legOf = (t: string) => legs?.find((l) => l.stock.t === t) ?? null;
  const summary = legs ? summarize(legs.filter((l) => l.best).map((l) => ({ q: l.best!, ok: l.verdict.ok }))) : null;
  const held = legs?.filter((l) => !l.verdict.ok) ?? [];
  const insight = useMemo(() => basketSessionCost(P, (legs ?? []).filter((l) => l.best).map((l) => ({ mint: l.best!.token.mint, usd: l.usd }))), [P, legs]);

  const pickPreset = (key: string) => {
    const p = presets.find((x) => x.key === key);
    if (!p) return;
    setPreset(key);
    setWeights(scaled(equalWeights(p.tickers)));
  };

  async function connectWallet(w: Wallet) {
    try { setWallet(await connect(w)); } catch (e) { alertLater((e as Error).message); }
  }

  return (
    <div className="app">
      <div className="top">
        <a className="brand" href="./" aria-label="Allot home">
          <Mark />
          <b>Allot</b>
        </a>
        <nav aria-label="Sections">
          <button aria-current={tab === 'build' ? 'page' : undefined} onClick={() => setTab('build')}>Build a basket</button>
          <button aria-current={tab === 'portfolio' ? 'page' : undefined} onClick={() => setTab('portfolio')}>Your portfolio</button>
        </nav>
        <div className="spacer" />
        <SessionPill now={now} />
        <WalletButton wallets={wallets} wallet={wallet} onConnect={connectWallet} onDisconnect={async () => { await disconnect(wallet); setWallet(null); }} />
      </div>

      {loadErr && <div className="note stop">Market data could not be loaded ({loadErr}). Try again in a minute.</div>}
      {!U && !loadErr && <div className="muted">Loading tokenized stocks from CoinGecko data…</div>}

      {U && tab === 'build' && (
        <>
          <h1 className="lede">A basket of US stocks on Solana, at fair prices.</h1>
          <p className="sub">
            Pick the stocks and the amount. Every leg is bought from whichever issuer is cheapest right now (xStocks, Ondo or Backpack),
            checked against CoinGecko's price and the pool's depth, and signed in one go.
          </p>
          <div className="grid">
            <div className="stack">
              <section className="panel" aria-labelledby="basket-h">
                <header><h2 id="basket-h">Basket</h2><p>{U.stocks.length} US stocks and ETFs have a tokenized version on Solana. Start from a set or add your own.</p></header>
                <div className="body">
                  <div className="presets" role="group" aria-label="Starting sets">
                    {presets.map((p) => (
                      <button key={p.key} className="chip" aria-pressed={preset === p.key} onClick={() => pickPreset(p.key)} title={p.blurb}>
                        {p.name}
                      </button>
                    ))}
                  </div>
                  <Allocation tickers={tickers} norm={norm} color={color} legOf={legOf} />
                  <LegsTable tickers={tickers} byT={byT} norm={norm} weights={weights} color={color} legOf={legOf} refOf={(s) => ref(s)}
                    onWeight={(t, v) => { setPreset(''); setWeights({ ...weights, [t]: v }); }}
                    onRemove={(t) => { setPreset(''); const w = { ...weights }; delete w[t]; setWeights(w); }} />
                  <AddStock stocks={U.stocks} have={tickers} onAdd={(t) => {
                    setPreset('');
                    const avg = tickers.length ? tickers.reduce((s, x) => s + weights[x], 0) / tickers.length : 10;
                    setWeights({ ...weights, [t]: Math.round(avg * 10) / 10 });
                  }} />
                </div>
              </section>

              <Backtest H={H} norm={norm} amount={amount} />
              <SurveyPanel U={U} P={P} />
            </div>

            <aside className="panel sticky" aria-labelledby="ticket-h">
              <header><h2 id="ticket-h">Order</h2><p>Quotes from Jupiter, checked against CoinGecko. Refreshes as you edit.</p></header>
              <div className="body">
                <label className="field">
                  <span>Amount</span>
                  <div className="amount">
                    <b>$</b>
                    <input inputMode="decimal" value={amount ? String(amount) : ''} aria-label="Amount in US dollars"
                      onChange={(e) => setAmount(Math.max(0, Number(e.target.value.replace(/[^0-9.]/g, '')) || 0))} />
                  </div>
                </label>
                <div className="field">
                  <span>Pay with</span>
                  <div className="seg-ctl" role="group" aria-label="Pay with">
                    {(['USDC', 'SOL'] as Pay[]).map((p) => <button key={p} aria-pressed={pay === p} onClick={() => setPay(p)}>{p}</button>)}
                  </div>
                </div>

                {!isRegular(sess) && (
                  <div className="note warn">
                    <b>{SESSION_LABEL[sess]}.</b> The tokens still trade, but the stocks do not until Wall Street opens
                    ({nextOpen(now).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' })} New York time),
                    so prices can drift from CoinGecko's and quotes can be wider.
                    {insight.open != null && insight.closed != null && insight.points > 20 && (
                      <> In our hourly survey these legs cost {pctBps(insight.closed)} over CoinGecko while closed, against {pctBps(insight.open)} while open.</>
                    )}
                  </div>
                )}

                <div className="cost" aria-live="polite">
                  {summary ? (
                    <>
                      <div className="row"><span>Buys</span><span>{legs!.filter((l) => l.verdict.ok).length} of {tickers.length} stocks</span></div>
                      <div className="row"><span>Spend</span><span>{usd(summary.usd)}</span></div>
                      <div className="row"><span>Worth at CoinGecko prices</span><span>{usd(summary.fairUsd)}</span></div>
                      <div className="row total">
                        <span>Cost over fair</span>
                        <span className={`pill ${tone(summary.costBps)}`}>{usd(summary.costUsd)} · {pctBps(summary.costBps)}</span>
                      </div>
                    </>
                  ) : <div className="muted small">{pricing ? 'Pricing…' : 'Add stocks and an amount to see the price.'}</div>}
                  {pricing && legs && <div className="muted small"><span className="spin" /> pricing {legs.length + 1} of {tickers.length}…</div>}
                  {priceErr && <div className="note stop">{priceErr}</div>}
                </div>

                {held.length > 0 && (
                  <div style={{ marginTop: 12 }}>
                    {held.map((l) => (
                      <div key={l.stock.t} className="note stop"><b>{l.stock.t} held back:</b> {l.verdict.ok ? '' : l.verdict.why}. Its {usd(l.usd)} stays in your wallet.</div>
                    ))}
                  </div>
                )}

                <details className="guard">
                  <summary>Guard: hold back a leg above {pctBps(guard.maxPremiumBps)} over CoinGecko or {guard.maxImpactPct}% price impact</summary>
                  <label>Max premium over CoinGecko (%)
                    <input type="number" step="0.1" min="0" value={guard.maxPremiumBps / 100} onChange={(e) => setGuard({ ...guard, maxPremiumBps: Number(e.target.value) * 100 })} />
                  </label>
                  <label>Max price impact (%)
                    <input type="number" step="0.1" min="0" value={guard.maxImpactPct} onChange={(e) => setGuard({ ...guard, maxImpactPct: Number(e.target.value) })} />
                  </label>
                </details>

                <BuyPanel legs={legs} pricing={pricing} pay={pay} wallet={wallet} wallets={wallets} onConnect={connectWallet}
                  solUsd={refs.solana ?? U.sol} guard={guard} />
                {pricedAt && <p className="muted small" style={{ marginBottom: 0 }}>Priced {ago(new Date(pricedAt).toISOString())}. Market data {ago(U.priced ?? U.updated)}.{' '}
                  <button className="link" onClick={copyLink}>{copied ? 'Link copied' : 'Copy a link to this basket'}</button></p>}
              </div>
            </aside>
          </div>
        </>
      )}

      {U && tab === 'portfolio' && (
        <Portfolio U={U} wallet={wallet} wallets={wallets} onConnect={connectWallet} target={norm} guard={guard} />
      )}

      <footer className="site">
        <span>Data provided by <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko</a> and GeckoTerminal.</span>
        <span>Swaps by <a href="https://jup.ag" target="_blank" rel="noreferrer">Jupiter</a>.</span>
        <span>Tokenized stocks are issued by Backed (xStocks), Backpack and Ondo Global Markets and are not offered to US persons. Not investment advice.</span>
        <a href="https://github.com/gyfps/allot" target="_blank" rel="noreferrer">Source</a>
      </footer>
    </div>
  );
}

/** Weights as percentages with one decimal, for editing. */
function scaled(w: Weights): Weights {
  return Object.fromEntries(Object.entries(w).map(([k, v]) => [k, Math.round(v * 1000) / 10]));
}

function alertLater(msg: string) { setTimeout(() => window.alert(msg), 0); }

export function Mark({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <rect width="64" height="64" rx="14" fill="#0E1726" />
      <rect x="10" y="24" width="16" height="16" rx="3" fill="#2F6FED" />
      <rect x="28" y="24" width="11" height="16" rx="3" fill="#1C9A6C" />
      <rect x="41" y="24" width="7" height="16" rx="3" fill="#E2A229" />
      <rect x="50" y="24" width="4" height="16" rx="2" fill="#E0533D" />
    </svg>
  );
}

function SessionPill({ now }: { now: Date }) {
  const s = session(now);
  return (
    <span className={`session ${isRegular(s) ? 'open' : 'closed'}`} title="Tokenized stocks trade 24/7; the shares they track trade in US hours">
      <i />{SESSION_LABEL[s]}
    </span>
  );
}

function WalletButton({ wallets, wallet, onConnect, onDisconnect }: {
  wallets: Wallet[]; wallet: Connected | null; onConnect: (w: Wallet) => void; onDisconnect: () => void;
}) {
  const [open, setOpen] = useState(false);
  if (wallet) return <button className="btn" onClick={onDisconnect} title="Disconnect">{short(wallet.address)}</button>;
  return (
    <div style={{ position: 'relative' }}>
      <button className="btn primary" onClick={() => (wallets.length === 1 ? onConnect(wallets[0]) : setOpen(!open))}>Connect wallet</button>
      {open && (
        <div className="panel" style={{ position: 'absolute', right: 0, top: '110%', zIndex: 10, padding: 8, minWidth: 220 }}>
          {wallets.length ? wallets.map((w) => (
            <button key={w.name} className="btn ghost" style={{ width: '100%', justifyContent: 'flex-start' }} onClick={() => { setOpen(false); onConnect(w); }}>
              <img src={w.icon} width={20} height={20} alt="" /> {w.name}
            </button>
          )) : <p className="small muted" style={{ margin: 8 }}>No Solana wallet found in this browser. Install Phantom, Solflare or Backpack.</p>}
        </div>
      )}
    </div>
  );
}

function Allocation({ tickers, norm, color, legOf }: { tickers: string[]; norm: Weights; color: (t: string) => string; legOf: (t: string) => Leg | null }) {
  if (!tickers.length) return <div className="alloc-empty">Add a stock to start a basket</div>;
  return (
    <div className="alloc" role="img" aria-label={tickers.map((t) => `${t} ${(norm[t] * 100).toFixed(1)}%`).join(', ')}>
      {tickers.map((t) => {
        const l = legOf(t);
        const b = l?.best?.premiumBps;
        return (
          <div key={t} className="seg" style={{ flexGrow: norm[t] || 0.0001, flexBasis: 0, background: color(t) }}>
            <b>{t}</b>
            <span className="foot">
              <small>{(norm[t] * 100).toFixed(1)}%</small>
              {l && norm[t] > 0.07 && (
                <span className={`notch ${l.verdict.ok ? tone(b, 50, 1e9) : 'stop'}`}>{l.verdict.ok ? pctBps(b, 1) : 'held'}</span>
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function LegsTable({ tickers, byT, norm, weights, color, legOf, refOf, onWeight, onRemove }: {
  tickers: string[]; byT: Record<string, Stock>; norm: Weights; weights: Weights; color: (t: string) => string;
  legOf: (t: string) => Leg | null; refOf: (s: Stock) => number | null; onWeight: (t: string, v: number) => void; onRemove: (t: string) => void;
}) {
  if (!tickers.length) return null;
  return (
    <div className="table-wrap"><table className="legs">
      <thead>
        <tr>
          <th>Stock</th><th className="num">Weight</th><th className="num">CoinGecko</th><th>Issuer used</th><th className="num">vs CoinGecko</th><th className="sr">Remove</th>
        </tr>
      </thead>
      <tbody>
        {tickers.map((t) => {
          const s = byT[t], l = legOf(t), best = l?.best;
          return (
            <tr key={t}>
              <td className="c-stock">
                <div className="tick">
                  <span className="sw" style={{ background: color(t) }} />
                  <span><b>{t}</b><small title={s.name}>{s.name}</small></span>
                </div>
              </td>
              <td className="num c-weight">
                <input className="weight" type="number" min="0" step="0.5" value={weights[t]} aria-label={`${t} weight`}
                  onChange={(e) => onWeight(t, Math.max(0, Number(e.target.value)))} />
                <div className="muted small">{(norm[t] * 100).toFixed(1)}%</div>
              </td>
              <td className="num c-ref">
                {usd(refOf(s))}
                <div className="small" style={{ color: (s.ch24 ?? 0) >= 0 ? 'var(--fair)' : 'var(--stop)' }}>{pct(s.ch24)}</div>
              </td>
              <td className="c-iss">
                <div className="issuers">
                  {s.tokens.map((k) => {
                    const opt = l?.options.find((o) => o.token.mint === k.mint);
                    const dead = !canTrade(k) || (l && !opt);
                    return (
                      <span key={k.mint} className={`iss ${best?.token.mint === k.mint ? 'pick' : ''} ${dead ? 'dead' : ''}`}
                        title={`${k.sym} by ${k.issuer}${k.blocked ? ` · ${k.blocked}` : k.liq ? ` · pool ${usdShort(k.liq)}` : rfqOnly(k) ? ' · quoted by market makers (RFQ)' : ' · no pool'}${opt ? ` · ${pctBps(opt.premiumBps)} via ${opt.route}` : ''}`}>
                        {k.issuer}{opt && best?.token.mint !== k.mint ? ` ${pctBps(opt.premiumBps, 1)}` : ''}
                      </span>
                    );
                  })}
                </div>
                {best && <div className="muted small">{best.shares.toFixed(4)} {best.token.sym} via {best.route}</div>}
              </td>
              <td className="num c-prem">
                {l ? (l.verdict.ok ? <span className={`pill ${tone(best?.premiumBps)}`}>{pctBps(best?.premiumBps)}</span> : <span className="pill stop">held back</span>)
                  : <span className="muted">…</span>}
                {best && <div className="muted small">{usd(l!.usd)}</div>}
              </td>
              <td className="num c-x"><button className="btn ghost" aria-label={`Remove ${t}`} onClick={() => onRemove(t)}>×</button></td>
            </tr>
          );
        })}
      </tbody>
    </table></div>
  );
}

function AddStock({ stocks, have, onAdd }: { stocks: Stock[]; have: string[]; onAdd: (t: string) => void }) {
  const [q, setQ] = useState('');
  const hits = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return [];
    return stocks.filter((x) => !have.includes(x.t) && tradable(x).length && (x.t.toLowerCase().startsWith(s) || x.name.toLowerCase().includes(s))).slice(0, 8);
  }, [q, stocks, have]);
  return (
    <div className="add">
      <input placeholder="Add a stock or ETF: ticker or name" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Add a stock" />
      {hits.length > 0 && (
        <ul>
          {hits.map((x) => (
            <li key={x.t}><button onClick={() => { onAdd(x.t); setQ(''); }}><b>{x.t}</b> <span className="muted">{x.name}</span> <span className="spacer" /> <span className="muted small">{x.tokens.length} issuer{x.tokens.length > 1 ? 's' : ''}</span></button></li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Backtest({ H, norm, amount }: { H: History | null; norm: Weights; amount: number }) {
  const base = amount > 0 ? amount : 1000;
  const r = useMemo(() => (H ? backtest(H.closes, norm, base) : null), [H, norm, base]);
  const spy = useMemo(() => (H && r?.start != null && H.closes.SPY ? backtest(H.closes, { SPY: 1 }, base, r.start) : null), [H, r?.start, base]);
  if (!H) return null;
  if (!r || !r.points.length) return null;
  const end = r.points.at(-1)!.value;
  const ret = (end / base - 1) * 100;
  const dd = maxDrawdown(r.points) * 100;
  const spyRet = spy?.points.length ? (spy.points.at(-1)!.value / base - 1) * 100 : null;
  return (
    <section className="panel bt" aria-labelledby="bt-h">
      <header>
        <h2 id="bt-h">If you had bought this basket on {new Date(r.start! * 1000).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}</h2>
        <p>Daily closes of the tokens on CoinGecko, bought once and held, no fees. Starts when every stock in the basket has a price.</p>
      </header>
      <div className="body">
        <div className="stats">
          <div><small>{usd(base, 0)} became</small><b>{usd(end, 0)}</b></div>
          <div><small>Return</small><b style={{ color: ret >= 0 ? 'var(--fair)' : 'var(--stop)' }}>{pct(ret)}</b></div>
          <div><small>Worst fall from a peak</small><b>{pct(-dd)}</b></div>
          {spyRet != null && <div><small>S&amp;P 500 (SPY) same days</small><b>{pct(spyRet)}</b></div>}
        </div>
        <LineChart money={(v) => usdShort(v)} series={[
          { name: 'Basket', color: '#0E1726', points: r.points },
          ...(spy?.points.length ? [{ name: 'SPY', color: '#7A869C', points: spy.points, dash: true }] : []),
        ]} />
        {r.missing.length > 0 && <p className="muted small">No CoinGecko history yet for {r.missing.join(', ')}; left out of the curve.</p>}
      </div>
    </section>
  );
}

/** Reads a basket from the page link: #b=AAPL:2,MSFT:1&usd=500&pay=SOL. Unknown tickers are dropped. */
function readLink(byT: Record<string, Stock>): { weights: Weights; usd?: number; pay?: Pay } | null {
  const q = new URLSearchParams(location.hash.slice(1));
  const weights: Weights = {};
  for (const part of (q.get('b') ?? '').split(',')) {
    const [t, w] = part.split(':');
    const n = Number(w);
    if (t && byT[t.toUpperCase()] && n > 0) weights[t.toUpperCase()] = n;
  }
  if (!Object.keys(weights).length) return null;
  const usd = Number(q.get('usd'));
  const pay = q.get('pay') === 'SOL' ? 'SOL' : q.get('pay') === 'USDC' ? 'USDC' : undefined;
  return { weights, usd: usd > 0 ? usd : undefined, pay };
}

function SurveyPanel({ U, P }: { U: Universe | null; P: Premiums | null }) {
  const s = useMemo(() => summarizeSurvey(U, P), [U, P]);
  const plain = (b: number | null) => (b == null ? '—' : `${(Math.abs(b) / 100).toFixed(2)}%`);
  if (!s) return null;
  const at = new Date(s.at * 1000).toISOString();
  return (
    <section className="panel survey" aria-labelledby="sv-h">
      <header>
        <h2 id="sv-h">What the hourly check sees</h2>
        <p>Every hour a job quotes a $100 buy and a $100 sell of each tokenized stock on Jupiter and compares them with CoinGecko. Last run {ago(at)}, {s.tokens} tokens.</p>
      </header>
      <dl className="body facts">
        <dt>A $100 buy costs</dt>
        <dd><b>{pctBps(s.buyMedian)}</b> over CoinGecko for the median token; a $100 sell {(s.sellMedian ?? 0) >= 0 ? <>gets <b>{plain(s.sellMedian)}</b> less</> : <>gets <b>{plain(s.sellMedian)}</b> more</>} than CoinGecko's price.</dd>
        <dt>Which issuer you pick</dt>
        <dd>
          Moves the price by <b>{plain(s.gapMedian)}</b> for the median stock and by <b>{plain(s.gapP75)}</b> or more for a quarter of the {s.gapStocks} stocks with several issuers.
          {s.widest && <> Widest among liquid ones: {s.widest.t}, {s.widest.cheap} {plain(s.widest.gap)} cheaper than {s.widest.dear}.</>}
        </dd>
        <dt>Wall Street closed vs open</dt>
        <dd>{s.openMedian != null && s.closedMedian != null
          ? <>Median $100 buy: <b>{pctBps(s.closedMedian)}</b> while closed, <b>{pctBps(s.openMedian)}</b> while open ({s.closedRuns} and {s.openRuns} hourly runs).</>
          : <>Being measured: {s.closedRuns} run{s.closedRuns === 1 ? '' : 's'} while closed and {s.openRuns} while open so far. The comparison appears once each side has three.</>}
        </dd>
        <dt>CoinGecko's unit</dt>
        <dd>{s.perToken} of {s.multTokens} dividend-multiplier tokens are quoted per token rather than per share on CoinGecko. Allot learns which from real fills and converts them before comparing.</dd>
      </dl>
    </section>
  );
}
