# Limit orders that earn

Name your price for XLM. Your USDC is lent on Blend until someone delivers the XLM at that price, so it earns while it waits.

It's for people holding USDC on Stellar who want XLM cheaper than it is today. A normal Stellar offer can wait at your price too, but the money behind it earns nothing.

Built for [Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail). Testnet only. The idea comes from [Paytience](https://x.com/PAYtienceApp), a Solana mobile hackathon winner.

## How to run

You need Node.js 22.12 or newer. There are no API keys and no environment variables.

```sh
git clone https://github.com/kamevetrics/earning-limit-orders
cd earning-limit-orders
npm install
npm run demo
```

`npm run demo` is the whole story on testnet. It makes its own test accounts on the first run, funds them from friendbot and Blend's faucet, places two orders, waits 30 seconds, lets the filler bot fill one at a set price of 0.095 USDC per XLM, cancels the other, and prints a Stellar Expert link for each step. Keys land in `.secrets/`, which git ignores.

### The web page

```sh
npm run web      # then open http://localhost:3000
```

You need the [Varial](https://varialwallet.com) wallet extension (Freighter's new name), switched to Testnet. Connect, press "Get test USDC", type a price, place the order, and cancel whenever you like.

Blend's faucet only gives USDC to an account with no USDC trustline. If yours has an empty one, remove it or use another account.

### The filler bot

```sh
npm run keeper                          # reads CoinGecko's XLM price every 15 seconds
npm run keeper -- --price 0.095 --once  # one pass at a price you choose
```

It fills every open order on the shared testnet contract once XLM is at least 0.3% under that order's price, not only your orders. It pays the XLM from its own test account and gets the order's USDC. To watch your own order fill, give it a `--price` a bit under yours.

### Tests

```sh
npm test            # 27 tests: amounts, page rules, bot, faucet check, price feed
npm run typecheck
cargo test          # 12 contract tests against a real Blend v2 pool in Soroban's test host
```

`cargo test` needs Rust. `rust-toolchain.toml` pulls in the WASM target.

### Deploy your own copy

```sh
npm run build:contract
npm run deploy
```

The new address goes into `deployments/testnet.json`, which the page and the scripts read.

## How it works

One Soroban contract holds every order's USDC as a single supply position in a Blend v2 pool, and each order records its share.

| Call | Who | What happens |
| --- | --- | --- |
| `place(owner, usdc, xlm)` | owner | The USDC goes into Blend. You say how much XLM you want for it. |
| `value(id)` | anyone | What the order's share is worth right now. |
| `fill(id, filler)` | anyone with the XLM | In one transaction you get your XLM and the interest, and the filler gets your USDC. |
| `cancel(id)` | owner only | You get your USDC back with what it earned. |

The order contract reads no price. It checks amounts, and whoever fills decides whether the trade is worth it.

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

One demo run on 26 December 2026:

| Step | Transaction |
| --- | --- |
| Order 14 placed: 10 USDC for 100 XLM | [`604a79a3`](https://stellar.expert/explorer/testnet/tx/604a79a346cd62c518f5e8cc349cc9db34df0ed5dc57a6883539e80433d44f9c) |
| Order 15 placed: 5 USDC for 62.5 XLM | [`2100fd8b`](https://stellar.expert/explorer/testnet/tx/2100fd8b97c67fa6f839a330423c43269a998e822ef510928e62a10f3df9a974) |
| Order 14 filled: the owner got 100 XLM and 0.0000034 USDC of interest | [`44d902c9`](https://stellar.expert/explorer/testnet/tx/44d902c94bc4a8928bb60a503725f373ac9563d37bbc71cf5158d969d8945c2b) |
| Order 15 cancelled: the owner got back 5.0000016 USDC | [`1cca5c50`](https://stellar.expert/explorer/testnet/tx/1cca5c502ee6edfa80b4e82342f41a3bb80855cc27374a72a516a70bbbc0d522) |
| Contract code uploaded | [`6a8599ed`](https://stellar.expert/explorer/testnet/tx/6a8599edf97c08af02e2f7d7e36c38f38ba57ee11181a89a07dbdef92ff41952) |
| Contract created | [`cffee6b7`](https://stellar.expert/explorer/testnet/tx/cffee6b751fddd5ed310193e51e349ea6335e9faac7d522f2390374203b1417a) |

The interest is tiny because those orders waited half a minute. Testnet rates say nothing about what mainnet would pay.

## What is a stand-in

- The demo hands the bot a fixed price so that one order is in reach and the other isn't.
- The bot's live CoinGecko price has only been tested with stand-in answers. It hasn't yet run against CoinGecko itself.
- The bot counts 1 USDC as 1 US dollar.
- The USDC here is Blend's testnet token, not Circle's.
- In the contract tests the Blend pool is real, and the price oracle that Blend reads is a mock.
- The web page has been run in a headless browser with a stand-in wallet and a stand-in price, not yet with the Varial extension or CoinGecko.

## Known limits

- Testnet only, and nobody has audited the contract.
- It buys XLM with USDC. No selling, no other pairs, no partial fills.
- Somebody has to fill. With no bot running, orders wait and keep earning.
- A fill always pays your price, even if XLM has since fallen well below it. The web page won't take a price above today's, though only while it can read today's price. The contract never checks.
- A testnet reset would wipe the contract. `npm run build:contract` and `npm run deploy` put it back; Blend's new addresses would go in `common/network.ts`.
- If all of Blend's USDC is borrowed, fills and cancels wait until some comes back.
- Rounding inside Blend can leave a filler up to 10 stroops (0.000001 USDC) short.
- An order's storage is kept alive for 120 days after it's placed. After that Stellar archives it, and it has to be restored before anyone can fill or cancel it.
- The page and the bot read orders one by one, which won't hold up with thousands of them.

## Layout

| Folder | What's in it |
| --- | --- |
| `contracts/limit-order` | the Soroban contract and its tests |
| `common` | code the page and the scripts share |
| `scripts` | deploy, demo, filler bot |
| `web` | the Next.js page |
| `deployments` | where the contract lives on testnet |
| `docs` | the design and the build plan |

MIT licence.
