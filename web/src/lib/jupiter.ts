// Jupiter Ultra: quotes, swap transactions and their execution, plus wallet holdings.
// Ultra builds the transaction, lands it and reports the real fill, so the app needs no RPC of its own.

const ULTRA = 'https://lite-api.jup.ag/ultra/v1';

export const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const SOL = 'So11111111111111111111111111111111111111112';

export interface Order {
  inAmount: string;
  outAmount: string;
  priceImpactPct: string | number; // a fraction: "0.0005" is 0.05%
  priceImpact?: number;             // the same, in percent
  feeBps?: number;
  swapType?: string;                // "rfq" when a market maker fills it (JupiterZ), "aggregator" for pools
  inUsdValue?: number;
  requestId: string;
  transaction: string | null; // base64, present when a taker is given
  router?: string;
  routePlan?: { swapInfo: { label?: string } }[];
  errorMessage?: string;
  error?: string;
}

export interface ExecResult {
  status: 'Success' | 'Failed';
  signature?: string;
  error?: string;
  code?: number;
  inputAmountResult?: string;
  outputAmountResult?: string;
}

async function json<T>(r: Response): Promise<T> {
  const body = await r.json().catch(() => ({}));
  if (r.status === 429 || r.status >= 500) throw new Error(`Jupiter ${r.status}`);
  if (!r.ok) throw new Error((body as { error?: string }).error || `Jupiter ${r.status}`);
  return body as T;
}

/** A quote (no taker) or a ready-to-sign transaction (with taker). */
export async function order(inputMint: string, outputMint: string, amount: bigint, taker?: string, signal?: AbortSignal): Promise<Order> {
  const q = new URLSearchParams({ inputMint, outputMint, amount: amount.toString() });
  if (taker) q.set('taker', taker);
  // Ultra's public endpoint rate-limits bursts: back off and retry on 429 / 5xx / network errors.
  let o: Order | undefined;
  for (let i = 0; ; i++) {
    try {
      o = await json<Order>(await fetch(`${ULTRA}/order?${q}`, { signal }));
      break;
    } catch (e) {
      const transient = /Jupiter (429|5\d\d)|fetch|network/i.test((e as Error).message);
      if (signal?.aborted || !transient || i >= 3) throw e;
      await new Promise((r) => setTimeout(r, 1500 * 2 ** i + Math.random() * 500));
    }
  }
  if (!o) throw new Error("No route");
  if (o.errorMessage || o.error) throw new Error(o.errorMessage || o.error);
  if (!o.outAmount || o.outAmount === '0') throw new Error('No route');
  return o;
}

export async function execute(signedTransaction: string, requestId: string): Promise<ExecResult> {
  return json<ExecResult>(await fetch(`${ULTRA}/execute`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ signedTransaction, requestId }),
  }));
}

export interface Holdings {
  sol: number;                                  // SOL, UI amount
  tokens: Record<string, { raw: bigint; ui: number; dec: number }>; // by mint, accounts summed
}

export async function holdings(owner: string): Promise<Holdings> {
  type Acc = { amount: string; uiAmount: number; decimals: number };
  const h = await json<{ uiAmount?: number; tokens?: Record<string, Acc[]> }>(await fetch(`${ULTRA}/holdings/${owner}`));
  const tokens: Holdings['tokens'] = {};
  for (const [mint, accs] of Object.entries(h.tokens ?? {})) {
    const raw = accs.reduce((s, a) => s + BigInt(a.amount), 0n);
    tokens[mint] = { raw, ui: accs.reduce((s, a) => s + (a.uiAmount ?? 0), 0), dec: accs[0]?.decimals ?? 0 };
  }
  return { sol: h.uiAmount ?? 0, tokens };
}

/** Route label for display, e.g. "Raydium CLMM → Orca". */
export const routeLabel = (o: Order) =>
  [...new Set((o.routePlan ?? []).map((r) => r.swapInfo?.label).filter(Boolean))].join(' → ') || o.router || 'Jupiter';

/** Price impact in percent; negative when the fill beats the market price. */
export const impactPct = (o: Order) => (o.priceImpact != null ? Number(o.priceImpact) : Number(o.priceImpactPct) * 100) || 0;
