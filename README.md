# TailGuard

Paste a Solana wallet address to see which holdings drive its losses in a simulated selloff, how much cash its priced holdings could raise in seven days if reported trading volume halves, and whether it could cover a hypothetical payment due in seven days — **Can this wallet pay?** A price tells you what you own; liquidity determines what you can pay. TailGuard uses CoinGecko market-cap tiers to apply price shocks, attributes the dollar loss by holding, and shows which positions would still have value left to sell. The estimate assumes daily sales of up to 10% of stressed reported volume. Holdings with unknown volume and tokens without a price are identified separately. The app runs in your browser without an API key.

- **Hackathon:** Long Tail Hackathon (Superteam × CoinGecko)
- **Track:** Trading & Financial Markets


## Screenshots

![Overview](docs/screenshots/01-overview.png)
![Days-to-Exit](docs/screenshots/02-days-to-exit.png)
![Stress test and Can this wallet pay?](docs/screenshots/03-stress-attribution.png)
![Risk summary](docs/screenshots/04-risk-summary.png)

---

## How CoinGecko API is used

TailGuard uses only the **public CoinGecko API** (`https://api.coingecko.com/api/v3`). **No API key is required.**

| Endpoint | Purpose |
| --- | --- |
| `GET /ping` | Health check on load; shows API status in the UI and degrades gracefully if CoinGecko is unreachable. |
| `GET /coins/markets?vs_currency=usd&ids=…` | Prices mapped tokens and provides market cap, 24h volume, ATH, and 24h price change. |
| `GET /simple/token_price/solana?contract_addresses=…&vs_currencies=usd` | Fetches USD prices by mint for unmapped tokens and mapped tokens without a usable market price. |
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
- **Proof of ownership:** the connected wallet’s public key must match the analyzed address. The browser verifies the Ed25519 signature over the exact UTF-8 message bytes, including the address, nonce, and timestamp, before showing “Ownership verified.” This uses Web Crypto and requires browser support for Ed25519.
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
| **Days-to-Exit** | `holding value / (0.10 × reported daily aggregate market volume)`, using CoinGecko `/coins/markets` `total_volume`. | A volume-based estimate at 10% participation per day. Missing or zero volume is unavailable. Select a holding to compare its estimate at current volume and at 50% lower volume. |
| **ATH drawdown** | Current price vs. all-time high (CoinGecko `ath_change_percentage`). | Highlights tokens that have already collapsed and may be in a structural downtrend. |
| **Market-cap tier** | Large / Mid / Small / Long-tail / Unknown, from CoinGecko market cap. | Smaller tiers historically fall harder in risk-off moves. |
| **Mint / freeze authority** | Read on-chain from each mint account. | An active mint authority can inflate supply; an active freeze authority can freeze your tokens. |
| **Volatility** | Standard deviation of daily returns from `market_chart`. | Realized risk per holding. |
| **Stress test** | Applies adjustable tier shocks to all priced holdings (defaults: Large −10%, Mid −20%, Small −40%, Long-tail −60%). Holdings with unavailable market cap use a flagged 0% fallback. | Shows portfolio value before and after the shock, the three largest dollar losses and the combined loss for other holdings. |
| **7-day stressed cash-raising estimate** | Same tier price shocks, with reported volume halved. Per holding, cash raisable in 7 days = `min(stressed value, 7 × 10% × 50% × reported 24h volume)`; the rest is still to sell. Missing volume is shown as volume unknown, never as cash or as illiquid. Reuses already-fetched CoinGecko data — zero extra API calls. | Answers the treasury question the two separate scenarios cannot: how much cash could this wallet raise in a week during the selloff, and which holdings tie up the rest? Cash + still to sell + volume unknown reconciles exactly to the after-shock value. |
| **Can this wallet pay?** | Enter a hypothetical USD payment due in 7 days (default $4,000). Coverage = estimated 7-day cash / payment; shortfall = payment − cash. The conclusion distinguishes a **valuation problem** (stressed priced value < payment), a **liquidity problem** (stressed value covers the payment on paper, but 7-day cash capacity does not — even if all volume-unknown holdings were fully sold), and **unknown liquidity** (coverage depends on holdings with no usable reported volume). Reuses the stress + 7-day cash result — zero extra API calls. | Turns the cash estimate into a treasury decision: a wallet can be worth enough and still not be able to pay. Example (Bonk MultiSig demo, live data checked 2026-12-12; figures move with markets): stressed priced value ≈ $4,261, estimated 7-day cash ≈ $3,223, so a hypothetical $4,000 payment is ≈ 81% covered with a ≈ $777 shortfall — a liquidity problem, driven by a long-tail holding with ≈ $1,044 stressed value but only ≈ $7 of estimated 7-day cash at its reported volume. |

## Attribution

**Data: CoinGecko API**

**Powered by [CoinGecko API](https://www.coingecko.com/en/api)**

## Limitations

- **CoinGecko public API rate limits:** the free public tier is rate-limited. TailGuard batches IDs and mints and caches market price responses for 60 seconds. Valuation and stress use all priced holdings, and the holdings table shows up to 20 by value. Heavy use may still hit 429s.
- **Solana public RPC limits:** heavier calls such as `getTokenLargestAccounts` on `api.mainnet-beta.solana.com` can return **429 Too Many Requests**. TailGuard retries with backoff; for reliable results set a **custom RPC URL** in settings.
- **Unpriced tokens:** tokens that CoinGecko does not price (unlisted, spam, NFTs, LP receipts) are **excluded from valuation and risk weights** and shown separately in an **Unpriced** section so they are never silently counted as value.
- Risk metrics are heuristics for education and monitoring, **not financial advice**.

## Configuration / `.env.example`

Because TailGuard uses only the public CoinGecko API, **no API key is needed** and `.env.example` contains no secrets. The only optional setting is `SOLANA_RPC_URL` (defaults to `https://api.mainnet-beta.solana.com`). Never commit real keys or private RPC URLs.

## License

MIT — see [LICENSE](LICENSE).

---

## Current Status / Dashboard
> Updated: 2026-12-14 ~07:24 KST (daily check: 4 README screenshots + 119s English-narrated demo video completed locally 2026-12-14, SUPERTEAM-SUBMISSION.md updated — only [FILL] left is the X handle; push, video upload, and Superteam submission pending Jay approval; latest GitHub commit still `598f1d2`)

| Item | State |
| --- | --- |
| Status | `in_progress` (tracker id 3) |
| App | Completed and E2E-verified with real data |
| English UI | **Complete and live** — verified 2026-12-12: zero Korean lines in `js/` |
| Stress-test bug | Fixed (commit `f5d53ebd`) |
| Stress totals | **Fixed this session** — headline + attribution now derive from the same full priced set (was: headline all-priced vs renderer top-20) |
| New features | Stress loss attribution (top 3 + Other row); Days-to-Exit volume shock (current vs 50% volume); **7-day stressed cash-raising estimate** (2026-12-12, Astra re-evaluation: price shock + halved volume, cash / still-to-sell / volume-unknown reconciling to after-shock value, zero extra API calls); **Can this wallet pay?** (2026-12-12: hypothetical 7-day payment vs stressed cash capacity — coverage %, shortfall, valuation-vs-liquidity-vs-unknown-volume conclusion, zero extra API calls) |
| Number fixes (this session) | Days-to-Exit 10% assumption now stated in UI + README; missing volume shows Unavailable (no red flag); ownership verification fixed (signer must match analyzed address + signature checked); stale results cleared on new analysis/failure; partial CoinGecko batches preserved |
| Tests | `node --check` 8/8 JS files pass; HTML suite **41/41 passed** (after Claude ping-pong rounds 1–2, commits `4139212`/`4fd2572`/`598f1d2`; run headlessly in Node with a DOM stub, real modules) |
| GitHub Pages | Live at https://jayhahn1.github.io/tailguard/ — verified 2026-12-12 ~14:18 KST with commit `598f1d2` reflected (HANDOFF 03) |

**Done:** app, E2E verification, public repo, GitHub Pages, English UI fix, stress fix, Codex feature + review ping-pong (round 2: all 7 fixes verified, no Critical/High remaining).
**Blocked:** none known.
**Open items:** live jsdom E2E vs real Solana RPC/CoinGecko not re-run after these changes (network blocked in this environment); browser/wallet-extension behavior unverified; browser rendering / wallet-extension behavior still unverified in a live browser.
**Done 2026-12-14:** 4 screenshots (`docs/screenshots/01–04`) embedded above; demo video `docs/tailguard-demo.mp4` (119s, English narration); `SUPERTEAM-SUBMISSION.md` updated (only [FILL]: X handle).
**Next (agent):** on Jay's approval, push, upload the video publicly, paste its URL into `SUPERTEAM-SUBMISSION.md`.
**Next (Jay):** approve push + video upload; Superteam Earn submission (own login) by **2026-12-16 08:59 KST**. (Optional CoinGecko Analyst form deadline 2026-12-13 08:59 KST has passed; outcome unverified as of 2026-12-14.)
**Reviews:** `~/workspace/crypto/reviews/tailguard-features-round1.md`, `tailguard-features-round2.md`, `tailguard-codex-round1.md`, `tailguard-codex-round2.md`, `tailguard-master-prompt.md`
