import { useState } from 'react';
import type { Wallet } from '@wallet-standard/base';
import { check, priceQuote, shares as sharesOf, type Guard } from '../lib/basket';
import { execute, holdings, impactPct, order, USDC } from '../lib/jupiter';
import { inputRaw, payMint, type Fill, type Leg, type Pay } from '../lib/pricing';
import { b64ToBytes, bytesToB64, signAll, type Connected } from '../lib/wallet';
import { pctBps, tone, usd } from '../lib/format';

type Phase = 'idle' | 'ordering' | 'signing' | 'sending' | 'done';

export function BuyPanel({ legs, pricing, pay, wallet, wallets, onConnect, solUsd, guard }: {
  legs: Leg[] | null; pricing: boolean; pay: Pay; wallet: Connected | null; wallets: Wallet[];
  onConnect: (w: Wallet) => void; solUsd: number | null; guard: Guard;
}) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [fills, setFills] = useState<Fill[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const ok = (legs ?? []).filter((l) => l.verdict.ok && l.best);
  const total = ok.reduce((s, l) => s + l.usd, 0);

  async function buy() {
    if (!wallet || !ok.length) return;
    setErr(null);
    setPhase('ordering');
    // Check the balance first: a leg the wallet cannot pay for would only fail later, one by one.
    try {
      const h = await holdings(wallet.address);
      const have = pay === 'USDC' ? (h.tokens[USDC]?.ui ?? 0) : h.sol * (solUsd ?? 0);
      const keep = pay === 'SOL' ? 0.02 * (solUsd ?? 0) : 0; // fees and new token accounts
      if (have < total + keep - 0.005) {
        setErr(`Not enough ${pay}: the wallet has ${usd(have)}${pay === 'SOL' ? ' in SOL' : ''}, this order needs ${usd(total + keep)}${keep ? ' (keeping 0.02 SOL for fees)' : ''}. Lower the amount.`);
        setPhase('idle');
        return;
      }
      const newAccounts = ok.filter((l) => !h.tokens[l.best!.token.mint]).length;
      if (pay === 'USDC' && h.sol < 0.0025 * newAccounts) {
        setErr(`Heads-up: the wallet holds ${h.sol.toFixed(4)} SOL. Each new token account costs about 0.002 SOL of rent; legs may fail without it.`);
      }
    } catch { /* balance unknown: carry on, Jupiter will say */ }
    // Fresh orders with the wallet as taker: these carry the transactions to sign.
    let list: Fill[] = ok.map((leg) => ({ leg, status: 'pending' as const }));
    setFills(list);
    list = await Promise.all(list.map(async (f) => {
      const k = f.leg.best!.token;
      try {
        const o = await order(payMint(pay), k.mint, inputRaw(f.leg.usd, pay, solUsd), wallet.address);
        if (!o.transaction) return { ...f, status: 'failed' as const, error: 'Jupiter returned no transaction (balance too low?)' };
        const q = priceQuote(k, f.leg.usd, BigInt(o.outAmount), impactPct(o), f.leg.ref);
        // The price can move between the preview and now: the same guard decides again.
        const v = check(q, guard);
        if (!v.ok) return { ...f, status: 'skipped' as const, error: `price moved: ${v.why}` };
        return { ...f, order: o };
      } catch (e) {
        return { ...f, status: 'failed' as const, error: (e as Error).message };
      }
    }));
    setFills(list);
    const toSign = list.filter((f) => f.order && f.status === 'pending');
    if (!toSign.length) { setPhase('done'); return; }

    setPhase('signing');
    let signed: Uint8Array[];
    try {
      signed = await signAll(wallet, toSign.map((f) => b64ToBytes(f.order!.transaction!)));
    } catch (e) {
      setErr(/reject|denied|cancel/i.test(String((e as Error).message)) ? 'You declined in the wallet. Nothing was sent.' : (e as Error).message);
      setFills(list.map((f) => (f.status === 'pending' ? { ...f, status: 'skipped', error: 'not signed' } : f)));
      setPhase('idle');
      return;
    }

    setPhase('sending');
    for (let i = 0; i < toSign.length; i++) {
      const f = toSign[i];
      const idx = list.indexOf(f);
      list[idx] = { ...f, status: 'signed' };
      setFills([...list]);
      try {
        const r = await execute(bytesToB64(signed[i]), f.order!.requestId);
        if (r.status === 'Success') {
          const k = f.leg.best!.token;
          const sh = sharesOf(BigInt(r.outputAmountResult ?? f.order!.outAmount), k);
          const spent = pay === 'USDC' ? Number(r.inputAmountResult ?? f.order!.inAmount) / 1e6 : f.leg.usd;
          const price = spent / sh;
          list[idx] = { ...f, status: 'done', signature: r.signature, shares: sh, price, premiumBps: f.leg.ref ? (price / f.leg.ref - 1) * 10_000 : null };
        } else {
          list[idx] = { ...f, status: 'failed', signature: r.signature, error: r.error || `code ${r.code}` };
        }
      } catch (e) {
        list[idx] = { ...f, status: 'failed', error: (e as Error).message };
      }
      setFills([...list]);
    }
    setPhase('done');
  }

  if (!wallet) {
    return (
      <div style={{ marginTop: 16 }}>
        <button className="btn primary big" disabled={!wallets.length} onClick={() => wallets[0] && onConnect(wallets[0])}>
          {wallets.length ? `Connect ${wallets.length === 1 ? wallets[0].name : 'a wallet'} to buy` : 'Install a Solana wallet to buy'}
        </button>
        <p className="muted small">Phantom, Solflare or Backpack. You sign every leg in one prompt; nothing leaves your wallet without it.</p>
      </div>
    );
  }

  const busy = phase === 'ordering' || phase === 'signing' || phase === 'sending';
  const done = fills.filter((f) => f.status === 'done');
  return (
    <div style={{ marginTop: 16 }}>
      <button className="btn primary big" disabled={busy || pricing || !ok.length} onClick={buy}>
        {phase === 'ordering' ? 'Preparing orders…' : phase === 'signing' ? 'Approve in your wallet…' : phase === 'sending' ? 'Sending…'
          : `Buy ${ok.length} stock${ok.length === 1 ? '' : 's'} · ${usd(total)}`}
      </button>
      {err && <div className="note stop" style={{ marginTop: 10 }}>{err}</div>}
      {fills.length > 0 && (
        <ul className="receipt" aria-live="polite" style={{ marginTop: 12 }}>
          {fills.map((f) => (
            <li key={f.leg.stock.t}>
              <span><b>{f.leg.stock.t}</b> <span className="muted small">{f.leg.best?.token.sym}</span></span>
              <span className="small" style={{ textAlign: 'right' }}>
                {f.status === 'done' && <>
                  {f.shares!.toFixed(4)} at {usd(f.price!)} <span className={`pill ${tone(f.premiumBps)}`}>{pctBps(f.premiumBps)}</span>{' '}
                  <a href={`https://solscan.io/tx/${f.signature}`} target="_blank" rel="noreferrer">tx</a>
                </>}
                {f.status === 'pending' && <span className="muted">quoting</span>}
                {f.status === 'signed' && <span className="muted"><span className="spin" /> landing</span>}
                {(f.status === 'failed' || f.status === 'skipped') && <span style={{ color: 'var(--stop)' }}>{f.status}: {f.error}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {phase === 'done' && done.length > 0 && (
        <div className="note fair" style={{ marginTop: 10 }}>
          Bought {done.length} of {fills.length}. {usd(done.reduce((s, f) => s + f.leg.usd, 0))} spent; the shares are in your wallet. See them under <b>Your portfolio</b>.
        </div>
      )}
    </div>
  );
}
