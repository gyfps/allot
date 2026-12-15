# Allot

**Buy a basket of US stocks on Solana at fair prices, and keep it balanced.**

Live app: **https://gyfps.github.io/allot/** · Demo video (2:15): **https://x.com/edklwdjagio/status/2131720046934434096** · Built for the CoinGecko × Superteam *Long Tail* hackathon, Trading & Financial Markets track.

Apple, NVIDIA, the S&P 500 and 250 more US stocks and ETFs now trade on Solana as tokens, but each one comes from three or four issuers (xStocks, Ondo, Backpack, Remora), each with its own market, depth and premium. Buying "a bit of the Magnificent 7" means seven swaps, seven guesses about which token is cheapest, and no idea whether you paid a fair price. Allot does it as one order:

1. **Pick a basket.** Start from a set (Magnificent 7, Chips, Index core, Dividend payers, Crypto economy) or add any of the 250-plus stocks, and set weights. The allocation bar shows the mix.
2. **Each leg is priced against every issuer.** For every stock, Allot asks Jupiter for a real quote on each issuer's token and keeps the cheapest price *per share* after fees and price impact.
3. **Every price is checked against CoinGecko.** A leg more than 1.5% above CoinGecko's price, or moving its pool more than 1%, is held back and its money stays in your wallet. You see the whole order's cost over fair value before you sign.
4. **One signature.** All legs go to the wallet in one prompt (Wallet Standard `signTransaction` with several transactions) and are executed through Jupiter. The receipt shows the price each leg got against CoinGecko.
5. **Keep it balanced.** The portfolio tab reads every tokenized stock a wallet holds, values it at CoinGecko prices, shows how far it drifted from the basket, and prices the trades that bring it back (sells first, then buys with the proceeds and any new USDC).

It also shows what the market is doing: an hourly check of real Jupiter quotes against CoinGecko for every tokenized stock (what a $100 buy and sell cost, how much the issuer choice moves the price, and how much more the same trade costs while Wall Street is closed), and a back-test of the basket against SPY over the past year.

| The Magnificent 7 for $1,000: cheapest issuer per stock, each price against CoinGecko | A real wallet's holdings, drift and the priced rebalance |
|---|---|
| ![Basket](docs/01-mag7.png) | ![Portfolio](docs/07-rebalance.png) |
| **Chips for $25,000:** bigger legs, the guard, the cost over fair | **One year back-test** from CoinGecko daily closes, against SPY |
| ![Order](docs/03-25k.png) | ![Back-test](docs/04-backtest.png) |
| **The hourly check:** every token quoted on Jupiter against CoinGecko | **On a phone** |
| ![Hourly check](docs/04b-survey.png) | <img src="docs/08-mobile.png" width="270" alt="Allot on a phone"> |


## For judges: try it in two minutes

- Open the live app. The Magnificent 7 basket prices itself within a few seconds: look at the "Issuer used" column (the cheapest issuer per stock, with the others' premiums) and "Cost over fair" in the order panel.
- Type `25000` as the amount, or switch to *Chips*: thin legs get held back, with the reason.
- Baskets live in the link, so they can be shared: [SPY ×3 + QQQ for $500](https://gyfps.github.io/allot/#b=SPY:3,QQQ:1&usd=500&pay=USDC).
- Open **Your portfolio → Open an example wallet**: a real Solana wallet holding 11 tokenized stocks (13 tokens), read-only, with its drift and the rebalancing trades priced live.
- To buy for real you need a Solana wallet (Phantom, Solflare, Backpack, Jupiter) with USDC or SOL. Tokenized stocks are not offered to US persons; check your issuer's terms.

## How it meets the judging criteria

| Criterion | In Allot |
|---|---|
| Usefulness | Buying "a bit of the Magnificent 7" on Solana is seven swaps across three or four issuers each. Allot makes it one order at the cheapest issuer per stock, checked against a fair price, and then keeps the basket balanced. |
| CoinGecko data at work | CoinGecko is the fair price for every leg (per-share, with the issuers' unit quirks handled), the guard that holds back an expensive leg, the stale-price check, the RWA aggregate that settles disagreeing issuers, and the year of daily closes behind the back-test. |
| Execution | Live, keyless page; real Jupiter quotes for every leg and issuer; 37 unit tests on every number; an hourly survey in GitHub Actions of what a $100 buy and sell really costs for each tokenized stock. |
| Solana integration | Tokenized stocks are Token-2022 mints; the dividend multiplier is read from each mint on chain; all legs are signed in one wallet prompt and executed through Jupiter; any wallet's holdings are read and valued for rebalancing. |
| Design and demo | One screen for the basket, one for the portfolio; every held-back leg says why; baskets travel in the link; works on a phone; 2:15 demo linked above. |

## How it fits together

```mermaid
flowchart LR
  subgraph hourly["GitHub Actions, every hour"]
    U["universe.mjs<br/>CoinGecko coins/list, coins/markets, rwas/markets<br/>GeckoTerminal pools · Solana RPC mint extensions"]
    Hs["history.mjs<br/>CoinGecko market_chart"]
    S["collect.mjs<br/>Jupiter buy + sell per token<br/>learns CoinGecko's unit per token"]
  end
  U --> D[("data/*.json<br/>in this repo")]
  Hs --> D
  S --> D
  D --> A["Allot in the browser<br/>(GitHub Pages, no backend)"]
  CG["CoinGecko simple/price<br/>live reference"] --> A
  A -- "quote every issuer" --> J["Jupiter Ultra<br/>/order"]
  A -- "one prompt, all legs" --> W["Your wallet<br/>Wallet Standard signTransaction"]
  W --> X["Jupiter Ultra /execute"] --> SOL[("Solana")]
```

## Are the numbers right?

This is the track's question, so here is how each number is made.

| Number | How it is computed |
|---|---|
| **Fair price** (CoinGecko reference) | The median of the stock's tokens' per-share CoinGecko prices (next rows), ignoring any market more than 10% away from the rest, so one stale market cannot move it (Remora's NVDA token trades 40% off; it is ignored). When two issuers disagree by more than that, CoinGecko's RWA aggregate for the stock (`/rwas/markets`) decides which one is live (RBLX on Dec 11: Backpack $71.64, xStocks $58.04, CoinGecko RWA $71.27). Refreshed live in the browser every minute. |
| **Shares received** | Jupiter's `outAmount` in on-chain units, divided by 10^decimals, **times the token's scaled-UI multiplier**. xStocks and Ondo reinvest dividends through a Token-2022 multiplier (1.0038 for AAPLx, 1.039 for ACNon today), so one token is more than one share. The data job reads the multiplier from each mint on chain (`scaledUiAmountConfig`, switching to the new multiplier once its effective time has passed). |
| **Per-share CoinGecko price** | CoinGecko quotes some of these tokens per share and others per token (ABT on Ondo per share, ACN on Ondo per token, the same day). Read the wrong way, a fair fill looks 2–4% off. The hourly survey compares each token's CoinGecko price with the mid of a real Jupiter buy and sell and keeps a running vote per token; tokens quoted per token are divided by their multiplier before they enter the reference. |
| **Premium** | Price paid per share ÷ fair price − 1, after Jupiter's fee and price impact. |
| **Cost over fair** | Σ (dollars spent − shares × fair price) over the legs that will actually be bought. |
| **Best issuer** | Lowest price per share; quotes within 1 bp go to the deeper pool. |
| **Max size for a pool** | For a constant-product pool with reserves R, a trade of size s moves the price by (1+s/R)²−1, so the largest trade within an impact limit i is (R/2)(√(1+i)−1). When a leg is held back for impact, the app says how much that pool takes within the limit. |
| **Rebalance** | Target dollars = weight × (holdings + new cash). Positions within 2 points of target are left alone; trades under $5 are skipped; sells run before buys so the buys can use the proceeds, and buys are scaled down so they never spend more than the sells raise plus the new cash. Sells never sell more tokens than the wallet holds. |
| **Back-test** | Buy-and-hold from the first day every leg has a CoinGecko daily close, against SPY over the same days. Legs without a year of history are named. CoinGecko's daily series for thin tokens carry bad prints over weekends and holidays (MU's token closed at $5,255 on July 4 between two closes near $974); closes far off their week's median, and runs of up to 3 days far off both neighbours, are replaced before the curve is drawn. Max drawdown is the largest peak-to-trough fall. |
| **Session premium** | Median of the hourly survey's buy premiums, split into regular US hours vs every other hour (pre-market, after hours, overnight, weekends, holidays, with the NYSE calendar for 2026–27). |

`web/src/lib/basket.test.ts` covers all of these with 37 unit tests, including the multiplier and CoinGecko-unit cases, the stale-market case, bad prints in history, issuer ties, the guard, the pool sizing formula, rebalancing with and without new cash, and the market calendar across a weekend.

## Is the risk handled?

- **Price guard.** Every leg is checked against CoinGecko twice: when priced, and again on the fresh, signable quote just before the wallet opens. If the price moved past the guard in between, that leg is dropped and you are told why. The limits (1.5% premium, 1% impact) are adjustable.
- **Balance first.** Before anything is signed, the wallet's USDC or SOL is checked against the whole order (keeping 0.02 SOL for fees when paying in SOL), and a missing SOL balance for new token accounts is flagged.
- **Held back, not forced.** A leg with no route, too thin a pool or too high a premium is skipped and its money stays in the wallet; the rest of the order goes ahead. The order panel lists every held-back leg and the reason.
- **Market hours.** Tokenized stocks trade 24/7 but the underlying market does not. Outside US hours the app says so, when the market next opens (New York time), and, once the hourly check has enough runs on both sides, how much more the basket's legs have cost while closed.
- **Nothing leaves your wallet without your signature.** Allot never holds funds or keys; transactions are built by Jupiter and signed in your wallet. There is no backend.
- **Stale prices are not fair prices.** If CoinGecko's newest price for a stock is more than 3 hours old, its leg is held back rather than checked against an old number.
- **Read-only by default.** The portfolio can be explored for any address without connecting anything.

## How the CoinGecko API is used

CoinGecko is the source of truth for what a fair price is, and the map of which tokens exist.

| Endpoint | Used for | Where |
|---|---|---|
| `/coins/list?include_platform=true` | Find every coin with a Solana contract that is a tokenized stock (xStocks, Ondo, Backpack, Remora), with its mint address | `scripts/universe.mjs` |
| `/coins/markets` | Price, 24h volume, 24h change, name and logo of each token | `scripts/universe.mjs` |
| `/onchain/networks/solana/tokens/multi/{mints}?include=top_pools` (GeckoTerminal) | Each token's top pool, its DEX and liquidity, used for pool sizing and to tell which tokens can be traded | `scripts/universe.mjs` |
| `/rwas/markets` | CoinGecko's aggregated tokenized price per stock, the tie-breaker when issuers disagree; also a check on our reference (on Dec 11 the two agreed to within 0.32%, median, across 257 stocks; where they differed by more than 2%, the Jupiter fills we checked sided with ours, e.g. ABT, PG, PEP, where the aggregate looks off by the dividend multiplier) | `scripts/rwa.mjs` |
| `/simple/price` | Live reference prices in the browser (cached 60 s), and for the hourly premium survey | `web/src/lib/data.ts`, `scripts/collect.mjs` |
| `/coins/{id}/market_chart?days=365&interval=daily` | A year of daily closes per stock for the back-test, from whichever of its tokens reaches furthest back | `scripts/history.mjs` |

A GitHub Actions job (`.github/workflows/data.yml`) runs every hour, rebuilds the universe every 6 hours, keeps history up to date, runs the premium survey, and commits the JSON to `data/`, which the app reads. The API key is a repository secret and is never shipped to the browser; the scripts detect a Pro or Demo key and fall back to the keyless API.

## How Solana is used

- **Swaps:** Jupiter Ultra `/order` for quotes and signable transactions (AMM routes and JupiterZ RFQ market makers, which is how Ondo's tokens trade), `/execute` to land them. Payment in USDC or SOL.
- **One prompt for the whole basket:** Wallet Standard `solana:signTransaction` with several transactions (`web/src/lib/wallet.ts`), so any standard wallet works without a wallet adapter library.
- **Token-2022:** the data job reads each mint with `getMultipleAccounts` (jsonParsed) for decimals and the `scaledUiAmountConfig` multiplier.
- **Holdings:** Jupiter Ultra `/holdings/{address}` for the connected or looked-up wallet.
- **Receipts:** every executed leg links to its transaction on Solscan.

## Run it yourself

Requirements: Node 20+.

```bash
git clone https://github.com/gyfps/allot && cd allot
cp .env.example .env            # optional: COINGECKO_API_KEY, SOLANA_RPC_URL

# the app (reads the published data from this repo)
cd web && npm ci && npm run dev  # http://localhost:5173
npm test                         # 37 unit tests

# the data (optional; writes to data/)
cd .. && node scripts/universe.mjs && node scripts/history.mjs && node scripts/collect.mjs
```

The end-to-end check (`web/e2e/run.mjs`, Playwright) loads the app, prices the Magnificent 7 and Chips baskets at $1,000 and $25,000, runs the backtest, opens the example wallet and prices a rebalance; CI runs it on every change to `web/`.

```
scripts/      data jobs: universe, history, hourly survey (CoinGecko, GeckoTerminal, Jupiter, Solana RPC)
data/         their output, committed hourly by Actions
web/src/lib/  basket math, reference price, Jupiter, Wallet Standard, US market calendar (+ tests)
web/src/ui/   order, portfolio, chart
```

## Attribution

Price and market data from [CoinGecko](https://www.coingecko.com) and [GeckoTerminal](https://www.geckoterminal.com). Swaps and holdings through [Jupiter](https://jup.ag). Tokenized stocks are issued by xStocks (Backed), Ondo Global Markets, Backpack and Remora; they are not offered to US persons. Allot is not affiliated with any of them and is not investment advice.

Built from December 1, 2026. MIT licence.
