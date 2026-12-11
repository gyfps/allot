// Solana wallets through the Wallet Standard: Phantom, Solflare, Backpack and any other wallet that
// registers itself in the page. No adapter library, no keys: the wallet signs, Jupiter lands.

import { getWallets } from '@wallet-standard/app';
import type { Wallet, WalletAccount } from '@wallet-standard/base';

const CHAIN = 'solana:mainnet';
type Feature = Record<string, { [k: string]: (...a: never[]) => unknown }>;

export interface Connected {
  wallet: Wallet;
  account: WalletAccount;
  address: string;
}

const isSolana = (w: Wallet) =>
  'standard:connect' in w.features && 'solana:signTransaction' in w.features && w.chains.some((c) => c.startsWith('solana:'));

export function listWallets(): Wallet[] {
  return getWallets().get().filter(isSolana);
}

/** Calls back whenever a wallet registers (they load after the page). Returns an unsubscribe. */
export function onWallets(cb: (w: Wallet[]) => void): () => void {
  const api = getWallets();
  const off = api.on('register', () => cb(listWallets()));
  cb(listWallets());
  return off;
}

export async function connect(wallet: Wallet): Promise<Connected> {
  const f = wallet.features as unknown as Feature;
  const res = (await (f['standard:connect'].connect as () => Promise<{ accounts: readonly WalletAccount[] }>)()) ?? { accounts: [] };
  const account = res.accounts[0] ?? wallet.accounts[0];
  if (!account) throw new Error('The wallet did not share an account');
  return { wallet, account, address: account.address };
}

export async function disconnect(c: Connected | null) {
  const f = c?.wallet.features as unknown as Feature | undefined;
  await (f?.['standard:disconnect']?.disconnect as (() => Promise<void>) | undefined)?.();
}

/**
 * Signs several transactions in one wallet prompt. Each input is a serialized (unsigned)
 * versioned transaction; the result is the signed bytes, in the same order.
 */
export async function signAll(c: Connected, txs: Uint8Array[]): Promise<Uint8Array[]> {
  const f = c.wallet.features as unknown as Feature;
  const sign = f['solana:signTransaction'].signTransaction as (
    ...inputs: { account: WalletAccount; transaction: Uint8Array; chain: string }[]
  ) => Promise<readonly { signedTransaction: Uint8Array }[]>;
  const out = await sign(...txs.map((transaction) => ({ account: c.account, transaction, chain: CHAIN })));
  return out.map((o) => o.signedTransaction);
}

export const b64ToBytes = (b: string) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
export const bytesToB64 = (u: Uint8Array) => {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
export const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
