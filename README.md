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
cargo test          # 12 contract tests against a real Blend v2 pool in Soroban's test host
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
| `fill(id, filler)` | anyone with the XLM | In one atomic transaction, the owner gets `xlm` plus all accrued Blend interest, and the filler gets the principal USDC. |
| `cancel(id)` | owner only | Returns the order's USDC plus accrued Blend interest to the owner. |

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

## On testnet

Contract: [`CCUORBSBBDAIDRDNSV4NE4HJJYV4SBCQ7PDBJZ6CYNIB7RIRLJFIDIJ2`](https://stellar.expert/explorer/testnet/contract/CCUORBSBBDAIDRDNSV4NE4HJJYV4SBCQ7PDBJZ6CYNIB7RIRLJFIDIJ2)

Verified transactions on Stellar testnet:

| Step | Transaction |
| --- | --- |
| Order 14 placed: 10 USDC for 100 XLM | [`604a79a3`](https://stellar.expert/explorer/testnet/tx/604a79a346cd62c518f5e8cc349cc9db34df0ed5dc57a6883539e80433d44f9c) |
| Order 15 placed: 5 USDC for 62.5 XLM | [`2100fd8b`](https://stellar.expert/explorer/testnet/tx/2100fd8b97c67fa6f839a330423c43269a998e822ef510928e62a10f3df9a974) |
| Order 14 filled: owner received 100 XLM + 0.0000034 USDC interest | [`44d902c9`](https://stellar.expert/explorer/testnet/tx/44d902c94bc4a8928bb60a503725f373ac9563d37bbc71cf5158d969d8945c2b) |
| Order 15 cancelled: owner received 5.0000016 USDC back | [`1cca5c50`](https://stellar.expert/explorer/testnet/tx/1cca5c502ee6edfa80b4e82342f41a3bb80855cc27374a72a516a70bbbc0d522) |
| Contract code uploaded | [`6a8599ed`](https://stellar.expert/explorer/testnet/tx/6a8599edf97c08af02e2f7d7e36c38f38ba57ee11181a89a07dbdef92ff41952) |
| Contract created | [`cffee6b7`](https://stellar.expert/explorer/testnet/tx/cffee6b751fddd5ed310193e51e349ea6335e9faac7d522f2390374203b1417a) |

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

- **Contract hardening (kept frozen in v1 to preserve deployed testnet WASM parity)**: enforce `shares > 0` after Blend deposit, extend instance storage TTL in `fill()` and `cancel()`, short-circuit `withdraw()` when `value_of == 0`, add pull-based interest fallback if an owner removed their USDC trustline, and assert `usdc != xlm` in `__constructor`.
- **Multi-pool Blend routing**: store `pool: Address` per order and route new deposits to the highest-yielding active pool passing status, utilization, and available-liquidity guards.
- **Conditional BLND emission harvesting**: automatically detect active supplier emissions and track per-order reward indexes when mainnet USDC supplier rewards are enabled.
- **Competitive execution rebates**: allow competing fillers to return a portion of favorable fill spreads directly to order owners.
- **Opt-in Range Orders mode**: hybrid Blend → Aquarius / SushiSwap V3 concentrated liquidity as a separate mode with explicit mixed-asset and price-reversal disclosures.

## Layout

| Folder | What's in it |
| --- | --- |
| `contracts/limit-order` | the Soroban contract and its 12 Rust tests |
| `common` | shared amounts, account balance, faucet checks, network addresses, price feed |
| `scripts` | deploy, one-command demo, filler bot |
| `web` | Next.js landing page (`/`), trading terminal (`/trade`), market/receipts/faucet APIs |
| `deployments` | deployed testnet contract & pool metadata |

MIT licence.
