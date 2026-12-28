# Rack

Yield-powered XLM accumulation on Stellar. Set a single target price (**Earn Limit**) or spread a budget across 2–5 price levels (**Earn Ladder**). Your waiting USDC is supplied to Blend v2 automatically, earning variable lending interest until someone delivers the XLM at your price, or until you cancel.

It's for people holding USDC on Stellar who want XLM cheaper than it is today. A standard Stellar DEX offer can wait at your price too, but the USDC behind it earns nothing.

Built for [Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail). Testnet only.

## How to run

You need Node.js 22.12 or newer. There are no API keys and no environment variables.

```sh
git clone https://github.com/kamevetrics/rack
cd rack
npm install
npm run demo
```

`npm run demo` runs the whole flow on Stellar testnet. It creates its own test accounts on the first run, funds them from friendbot and Blend's faucet, places two orders, waits 30 seconds, lets the filler bot fill one at a set price of 0.095 USDC per XLM, cancels the other, and prints a Stellar Expert link for each step. Keys land in `.secrets/`, which git ignores.

### The web app (overview & trading terminal)

```sh
npm run web      # then open http://localhost:3000 (overview) or http://localhost:3000/trade
```

Connect with any Stellar wallet switched to Testnet via **Stellar Wallets Kit**: **Varial** (formerly Freighter), **Albedo** (browser popup, no extension required), **xBull**, **LOBSTR**, **Hana**, or **Rabet**.

Inside `/trade`:
- **Live Stellar DEX chart**: native `1m`, `5m`, `15m`, `1h`, `4h`, and `1D` XLM/USDC candlesticks from Stellar Horizon (`trade_aggregations`), with click-to-set target prices and live dashed order overlays.
- **Earn Limit & Earn Ladder**: place a single limit order or split one budget across 2–5 independent on-chain rungs so unfilled lower rungs keep earning Blend interest separately.
- **Order Liquidity Health**: real-time estimates (`Ready to settle`, `Limited liquidity`, `Waiting for liquidity`, `Principal shortfall`) computed from Blend v2's pool status, utilization, and available USDC.
- **On-chain Settlement Receipts**: decodes `Filled` and `Cancelled` contract events to show exact Blend interest earned, effective entry price, and direct Stellar Expert links.

Press **Get test USDC** to fund a new testnet wallet from Blend's faucet. Note that Blend's faucet only gives USDC to an account with no USDC trustline; if yours has an empty one, remove it or use another account. You can cancel an open order yourself whenever Blend has enough free USDC liquidity.

### The filler bot

```sh
npm run keeper                          # reads CoinGecko's XLM price every 15 seconds
npm run keeper -- --price 0.095 --once  # one pass at a price you choose
```

It fills every open order on the shared testnet contract once XLM is at least 0.3% under that order's price, not only your orders. It pays the XLM from its own test account and gets the order's USDC. To watch your own order fill, give it a `--price` a bit under yours.

### Tests

```sh
npm test            # 48 TypeScript tests: amounts, account balance, page rules, ladder planner, Blend APY, candles, bot, faucet check, price feed
npm run typecheck
cargo test          # 17 contract tests against a real Blend v2 pool in Soroban's test host
```

`cargo test` needs Rust. `rust-toolchain.toml` pulls in the WASM target.

### Deploy your own copy

```sh
npm run build:contract
npm run deploy
```

The new address goes into `deployments/testnet.json`, which the web app and scripts read.

## How it works

One Soroban contract holds every order's USDC as a single supply position in a Blend v2 pool, and each order records its exact `shares` delta so orders stay strictly isolated.

| Call | Who | What happens |
| --- | --- | --- |
| `place(owner, usdc, xlm)` | owner | Transfers USDC into Blend v2 and records an order for `xlm`. |
| `value(id)` | anyone | What the order's Blend share is worth right now. |
| `fill(id, filler)` | anyone with the XLM | In one atomic transaction, the owner gets `xlm` plus all accrued Blend interest (or held as claimable if their USDC trustline cannot receive it), and the filler gets the principal USDC. |
| `cancel(id)` | owner only | Returns the order's USDC plus accrued Blend interest to the owner. |
| `claim_interest(owner)` | owner only | Claims any USDC interest held after a fill could not push it directly. |

The order contract reads no price oracle. It checks exact token amounts, and whoever fills decides whether the trade is worth it.

## Rules, and the test that holds each one

| Rule | Test in `contracts/limit-order/src/test.rs` |
| --- | --- |
| A fill sends you exactly the XLM you asked for, plus the interest | `fill_pays_xlm_and_interest` |
| Only you can cancel, and only the filler can spend the filler's XLM | `each_call_needs_its_signer` |
| One order can't take another's money | `orders_stay_separate` |
| An order closes once | `an_order_closes_once` |
| If Blend has lost money, filling is refused and cancel returns what's left | `a_pool_loss_refuses_the_fill_but_not_the_cancel` |
| If borrowers hold Blend's cash, nothing moves and the order stays open | `no_free_cash_leaves_order_open` |
| Less than 1 USDC, or no XLM, is refused | `refuses_bad_amounts` |
| Zero Blend supply shares are refused and rolled back | `place_refuses_zero_shares` |
| Fills and cancels keep instance storage TTL alive | `fill_and_cancel_extend_instance_ttl` |
| If an owner's USDC trustline cannot receive interest on fill, interest is held and claimable later | `fill_holds_interest_when_owner_usdc_transfer_fails_and_owner_can_claim` |
| Cancel still closes an order cleanly under total pool loss | `cancel_succeeds_even_on_total_pool_loss` |
| Constructor rejects duplicate pool/token addresses | `constructor_rejects_duplicate_tokens` |

## On testnet

Contract: [`CATIHBP2XPPQPXT4NSG2NBD22SASHINBMUNLMB7EZGV5NX6LVA4XVV5G`](https://stellar.expert/explorer/testnet/contract/CATIHBP2XPPQPXT4NSG2NBD22SASHINBMUNLMB7EZGV5NX6LVA4XVV5G)

Verified transactions on Stellar testnet (28 December 2026):

| Step | Transaction |
| --- | --- |
| Order 1 placed: 10 USDC for 100 XLM | [`2a0bfd6c`](https://stellar.expert/explorer/testnet/tx/2a0bfd6cbfa0e7a03d3ab503f1d6b3fb3af2bf830bb2f82d2c4063fdc6752191) |
| Order 2 placed: 5 USDC for 62.5 XLM | [`83cd0b1b`](https://stellar.expert/explorer/testnet/tx/83cd0b1bf6df630cd3b4660768502c0feed7160f2a04a7522a65fe499217ef26) |
| Order 1 filled: owner received 100 XLM + 0.0000048 USDC interest | [`2e785785`](https://stellar.expert/explorer/testnet/tx/2e785785ac4321780e204f7e08a4eab7e18850a263460af2c86caa86202c77b5) |
| Order 2 cancelled: owner received 5.0000026 USDC back | [`73700888`](https://stellar.expert/explorer/testnet/tx/7370088883a0100ae3710023b37bf84f2d918af401e33a3298a7a672dd735602) |
| Contract code uploaded (WASM `dadbec03…`) | [`a4f31880`](https://stellar.expert/explorer/testnet/tx/a4f31880c1705f5b4131bef2333ff0ca9520039540ce6bd49b79eafd95bcfd93) |
| Contract created | [`4b5412ba`](https://stellar.expert/explorer/testnet/tx/4b5412baf7d2b9becaf93b449c1cd1ea33dbf4d70f792888ef759e6dd211866f) |

The interest on those short test runs is tiny because those orders waited half a minute. Testnet rates say nothing about mainnet yields.

## What is a stand-in

- `npm run demo` passes the bot a fixed price (`0.095`) so one order is reliably in reach and the other isn't. (The bot's live CoinGecko mode has also been verified against CoinGecko on testnet.)
- The bot treats 1 USDC as 1 US dollar.
- The USDC on testnet is Blend's test token, not Circle's mainnet USDC.
- In the Rust contract tests, the Blend pool is real while Blend's price oracle is a mock.
- Live wallet transactions have been verified on testnet; multi-wallet signing across all six Stellar Wallets Kit providers uses the standard SEP-43 / kit modules.

## Known limits

- Testnet only, and unaudited.
- Supports USDC → XLM buy orders only. No selling, no other pairs, no partial fills.
- Someone has to fill. With no keeper running, orders wait and keep earning.
- A fill always pays your exact limit price, even if XLM drops further below it. The UI prevents entering a target above live market price while the price feed is reachable, though the contract itself is oracle-free.
- Withdrawals depend on Blend pool solvency and available USDC liquidity. If borrowers utilize 100% of Blend's USDC reserve, fills and cancels wait until liquidity returns.
- Rounding inside Blend can leave a filler up to 10 stroops (0.000001 USDC) short.
- An order's persistent storage TTL is extended to 120 days on write; after that it must be restored before anyone can fill or cancel it.
- A testnet reset would wipe the contract (`npm run build:contract` and `npm run deploy` put it back; updated Blend addresses go in `common/network.ts`).
- The app and bot read orders one by one (with closed-order caching in the UI), which won't scale to thousands of concurrent open orders without an indexer.

## Roadmap (V2)

- **Multi-pool Blend routing**: store `pool: Address` per order and route new deposits to the highest-yielding active pool passing status, utilization, and available-liquidity guards.
- **Conditional BLND emission harvesting**: automatically detect active supplier emissions and track per-order reward indexes when mainnet USDC supplier rewards are enabled.
- **Competitive execution rebates**: allow competing fillers to return a portion of favorable fill spreads directly to order owners.
- **Opt-in Range Orders mode**: hybrid Blend → Aquarius / SushiSwap V3 concentrated liquidity as a separate mode with explicit mixed-asset and price-reversal disclosures.

## Layout

| Folder | What's in it |
| --- | --- |
| `contracts/limit-order` | the Soroban contract and its 17 Rust tests |
| `common` | shared amounts, account balance, faucet checks, network addresses, price feed |
| `scripts` | deploy, one-command demo, filler bot |
| `web` | Next.js landing page (`/`), trading terminal (`/trade`), market/receipts/faucet APIs |
| `deployments` | deployed testnet contract & pool metadata |

MIT licence.
