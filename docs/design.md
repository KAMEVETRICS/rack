# Limit orders that earn: design

## What it is

A limit order to buy XLM that earns interest while it waits. You put in USDC and name your price. Blend lends that USDC out until you get XLM at your price.

It is for someone holding USDC on Stellar who wants XLM cheaper than today. Stellar's built-in offers can hold a price, but the waiting money earns nothing.

It is an entry for [Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail). The idea comes from [Paytience](https://x.com/PAYtienceApp), a Solana mobile hackathon winner.

## How an order works

1. **Placed.** You send USDC and say how much XLM you want for it. The contract lends the USDC on Blend.
2. **Waiting.** The order earns Blend's lending interest. You can cancel at any time and get your USDC back with what it earned.
3. **Filled.** Anyone can deliver the XLM you asked for. In the same transaction you receive the XLM and the interest, and the filler receives your USDC.

A fill sends you all your XLM or moves nothing. The contract checks only the amounts, so it needs no price feed.

## Ways considered

| Way | For it | Against it |
| --- | --- | --- |
| A pool pays a premium up front, as Pacifica's [Print](https://docs.pacifica.fi/print/yield) does | Can pay far more | Needs a price feed, a funded pool and option pricing. You may buy above market in a crash. Close to [Writ](https://github.com/caxtonacollins/writ), already entered |
| Lend the USDC, and the contract swaps it on an exchange | Whoever triggers it needs no XLM | Two protocols to connect. The testnet exchange must also trade Blend's test USDC |
| **Lend the USDC, and anyone delivers the XLM (chosen)** | The contract only has to talk to Blend | Whoever fills needs XLM in hand |

## What gets built

Testnet only.

- **Contract** (Rust, Soroban): place, fill, cancel, and read an order with its value now. It keeps one position in Blend, tracks each order's share, and stops waiting orders from expiring.
- **Filler bot** (TypeScript): watches a public XLM price and fills orders that are in reach. A setting fixes the price for demos.
- **Web page** (Next.js, Varial wallet, formerly Freighter): place an order, see what it has earned, cancel.
- **Demo script:** one command places two orders, fills one, cancels the other and prints the transaction links.
- **Tests** against a real Blend pool inside Soroban's test setup.
- **README:** what it is, how to run it, what is mocked, contract IDs and transaction hashes.

## Rules it must not break

- You never get less XLM than you asked for.
- Only you can cancel your order.
- One order can never take another order's money.
- An order is filled or cancelled only once.
- If Blend has lost money and your deposit is no longer all there, filling is refused. You can still cancel and take what is left.
- The page shows what an order has earned, never a promised rate.

Not being built: selling XLM, other pairs, partial fills, fees or tips, leverage, mainnet.

## Checked facts and risks

Blend's test pool is active. Its [SDK](https://github.com/blend-capital/blend-contract-sdk) can start a real pool inside tests.

| Testnet item | Address, from [blend-utils](https://github.com/blend-capital/blend-utils) |
| --- | --- |
| Blend pool | `CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF` |
| USDC | `CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU` |
| XLM | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |

- **Test USDC** comes from Blend's faucet.
- **Cash in Blend:** if borrowers have taken all the USDC, fills and cancels wait until some comes back.
- **Testnet resets** change addresses.
