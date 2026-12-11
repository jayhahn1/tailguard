# TailGuard

**See the tail risk hiding in your Solana wallet.** TailGuard prices every token in a Solana wallet with CoinGecko market data and scores the portfolio for concentration, liquidity, drawdown, token-authority and stress-scenario risk — all in a static web app with no backend and no API keys.

- **Hackathon:** Long Tail Hackathon (Superteam × CoinGecko)
- **Track:** Trading & Financial Markets

---

## How CoinGecko API is used

TailGuard uses only the **public CoinGecko API** (`https://api.coingecko.com/api/v3`). **No API key is required.**

| Endpoint | Purpose |
| --- | --- |
| `GET /ping` | Health check on load; shows API status in the UI and degrades gracefully if CoinGecko is unreachable. |
| `GET /simple/token_price/solana?contract_addresses=…&vs_currencies=usd&include_market_cap=true&include_24hr_vol=true` | Prices SPL tokens directly by **mint address** — the primary pricing path for wallet holdings. |
| `GET /coins/markets?vs_currency=usd&ids=…` | Enriches mapped tokens with market cap (→ tier), 24h volume (→ Days-to-Exit), ATH and ATH change (→ drawdown), and 24h price change. |
| `GET /coins/{id}/market_chart?vs_currency=usd&days=…` | Historical prices used to compute daily returns and realized volatility per holding. |
| `GET /search/trending` | Shows currently trending coins and flags holdings that are trending (hype / reflexivity risk). |
| `GET /global` | Global market context (total market cap, 24h change, BTC dominance) displayed alongside portfolio risk. |

**Caching:** every CoinGecko response is cached in `sessionStorage` for **60 seconds** (`CACHE_TTL` in `js/config.js`). Repeated analyses of the same wallet, or switching between demo wallets, reuse cached data instead of hitting the public rate limit. Mint → CoinGecko id mappings are persisted in IndexedDB (`js/mapping.js`) so they survive reloads.

## How Solana is used

- **Wallet connection:** Phantom, Solflare and Backpack via their injected browser providers (`window.phantom.solana`, `window.solflare`, `window.backpack`). No wallet adapter bundle, no build step.
- **Paste an address:** any public Solana address can be analyzed read-only — no wallet needed.
- **RPC calls (JSON-RPC over HTTPS):**
  - `getBalance` — native SOL balance.
  - `getTokenAccountsByOwner` (SPL Token + Token-2022 programs, `jsonParsed`) — all token holdings and amounts.
  - `getAccountInfo` on each mint — decimals, supply, **mint authority** and **freeze authority**.
- **Proof of ownership:** a connected wallet can sign a human-readable message with `signMessage`; the signature is verified client-side (ed25519) so the report can be labeled “owner verified”.
- **Network:** mainnet-beta by default (`https://api.mainnet-beta.solana.com`). Devnet or any custom RPC (Helius, Triton, QuickNode, …) can be used by changing the RPC URL in the app settings / `js/config.js`.

## How to run

TailGuard is plain static files (HTML + CSS + ES modules). **There is no build step.**

```bash
git clone <this-repo>
cd tailguard

# Option A
python3 -m http.server 8000

# Option B
npx serve -l 8000 .
```

Then open **http://localhost:8000**.

> ES modules must be served over HTTP; opening `index.html` via `file://` will not work.

### Tests

Unit tests for the risk math and formatting helpers run in the browser — no Node or test runner required. With the server running, open:

```
http://localhost:8000/tests/risk.test.html
```

The page shows `X passed, Y failed` plus the result of each test.

## Demo

You don't need a wallet to try TailGuard. The app ships with demo wallets (`data/demo-wallets.json`) — well-known **public** addresses:

- **Bonk MultiSig** — a treasury heavily concentrated in a single long-tail asset.
- **Wasabi LP Vault** — a protocol vault with a mix of liquid and illiquid tokens.

1. Open the app.
2. Pick a demo wallet from the **Demo** selector (or paste any Solana address).
3. Click **Analyze** to see holdings, prices, risk scores and the stress test.

## Risk model

| Metric | Definition | Why it matters |
| --- | --- | --- |
| **Concentration (HHI)** | Herfindahl–Hirschman Index: `Σ wᵢ²` over priced holding weights. 1.0 = single asset; `1/n` = equal weight. | Measures how much of the portfolio rides on one or two tokens. |
| **Days-to-Exit** | `holding value / 24h trading volume` (per token). | How many days of full market volume it would take to unwind — a proxy for liquidity / slippage risk. |
| **ATH drawdown** | Current price vs. all-time high (CoinGecko `ath_change_percentage`). | Highlights tokens that have already collapsed and may be in a structural downtrend. |
| **Market-cap tier** | Large / Mid / Small / Long-tail / Unknown, from CoinGecko market cap. | Smaller tiers historically fall harder in risk-off moves. |
| **Mint / freeze authority** | Read on-chain from each mint account. | An active mint authority can inflate supply; an active freeze authority can freeze your tokens. |
| **Volatility** | Standard deviation of daily returns from `market_chart`. | Realized risk per holding. |
| **Stress test** | Applies a shock per tier (defaults: Large −10%, Mid −20%, Small −40%, Long-tail −60%) with **adjustable sliders**. | Shows portfolio value before/after a market-wide drawdown and which positions drive the loss. |

## Attribution

**Data: CoinGecko API**

**Powered by [CoinGecko API](https://www.coingecko.com/en/api)**

## Limitations

- **CoinGecko public API rate limits:** the free public tier is rate-limited. TailGuard batches ids/mints (`MAX_PRICE_IDS`), caps holdings analyzed (`MAX_HOLDINGS`), and caches responses for 60s, but heavy use may still hit 429s — wait a minute and retry.
- **Solana public RPC limits:** heavier calls such as `getTokenLargestAccounts` on `api.mainnet-beta.solana.com` can return **429 Too Many Requests**. TailGuard retries with backoff; for reliable results set a **custom RPC URL** in settings.
- **Unpriced tokens:** tokens that CoinGecko does not price (unlisted, spam, NFTs, LP receipts) are **excluded from valuation and risk weights** and shown separately in an **Unpriced** section so they are never silently counted as value.
- Risk metrics are heuristics for education and monitoring, **not financial advice**.

## Configuration / `.env.example`

Because TailGuard uses only the public CoinGecko API, **no API key is needed** and `.env.example` contains no secrets. The only optional setting is `SOLANA_RPC_URL` (defaults to `https://api.mainnet-beta.solana.com`). Never commit real keys or private RPC URLs.

## License

MIT — see [LICENSE](LICENSE).
