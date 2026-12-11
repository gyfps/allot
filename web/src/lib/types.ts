/** One tokenized version of a stock on Solana (one issuer's token). */
export interface Token {
  id: string;            // CoinGecko coin id
  issuer: Issuer;
  sym: string;           // token symbol, e.g. AAPLx
  mint: string;          // Solana mint
  dec: number;           // mint decimals
  /**
   * Token-2022 scaled-UI-amount multiplier. xStocks fold dividends and splits into it, so one
   * on-chain unit can stand for more than one share. 1 when the mint has no such extension.
   */
  mult: number;
  p: number | null;      // CoinGecko price, USD (per share, or per token when cgUnit is 'token')
  /** 'token' when CoinGecko quotes this token per on-chain token rather than per share (learned hourly). */
  cgUnit?: 'token';
  /** Set when a normal wallet cannot buy it: new accounts start frozen, or transfers are paused. */
  blocked?: 'approved wallets only' | 'transfers paused';
  v24: number | null;    // CoinGecko 24h volume, USD
  liq: number | null;    // GeckoTerminal top-pool reserve, USD
  pool: string | null;   // top pool address
  dex: string | null;    // top pool DEX
}

export type Issuer = 'xStocks' | 'Backpack' | 'Ondo' | 'Remora';

/** A US stock or ETF with at least one tokenized version on Solana. */
export interface Stock {
  t: string;             // ticker, e.g. AAPL
  name: string;
  kind: 'stock' | 'etf';
  /** CoinGecko reference price per share: median of the issuer tokens' per-share CoinGecko prices. */
  ref: number | null;
  /** CoinGecko's RWA aggregate price for the stock (/rwas/markets); breaks ties when issuers disagree. */
  rwa?: number | null;
  rwaId?: string;
  ch24: number | null;   // 24h change (%) of the most liquid token on CoinGecko
  tokens: Token[];
}

export interface Universe {
  updated: string;
  /** When the hourly survey last refreshed the references (falls back to updated). */
  priced?: string;
  stocks: Stock[];
  sol: number | null;    // SOL price on CoinGecko, USD
}

/** Hourly fair-price survey: buying and selling $100 of each token through Jupiter, against CoinGecko. */
export interface Premiums {
  updated: string;
  /** When the hourly survey last refreshed the references (falls back to updated). */
  priced?: string;
  /** mint -> [unix seconds, buy premium bps, sell discount bps][] */
  series: Record<string, [number, number | null, number | null][]>;
}

export interface History {
  updated: string;
  /** When the hourly survey last refreshed the references (falls back to updated). */
  priced?: string;
  /** ticker -> [unix seconds at UTC midnight, close USD][] from CoinGecko daily history */
  closes: Record<string, [number, number][]>;
}
