# Earning Limit Orders Implementation Plan

> **For agentic workers:** executed with superpowers:executing-plans, task by task, tests first.

**Goal:** A limit order to buy XLM with USDC, where the USDC is lent on Blend while it waits.

**Architecture:** One Soroban contract holds every order's USDC as a single Blend supply position and tracks each order's share. Anyone fills an open order by delivering the XLM. TypeScript scripts and a Next.js page talk to the contract over testnet RPC.

**Tech Stack:** Rust, soroban-sdk 25, blend-contract-sdk 2.25.0, target `wasm32v1-none`; TypeScript with @stellar/stellar-sdk 17; Next.js 16 with @stellar/freighter-api 6.

**Spec:** docs/design.md

## Global Constraints

- Testnet only. Secret keys never go into the repo.
- Every claim in the README has a test or a transaction hash behind it.
- Commit after each test passes.
- Amounts are in stroops (7 decimals). Smallest order 1 USDC (`10000000`). Rounding allowed on a fill: 10 stroops.
- Blend request types: 0 deposit, 1 withdraw. `b_rate` scale: 1,000,000,000,000.
- RPC `https://soroban-testnet.stellar.org`
- Blend pool `CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF`
- USDC `CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU`, issuer `GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56`
- XLM `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`
- Faucet `https://ewqw4hx7oa.execute-api.us-east-1.amazonaws.com/getAssets?userId={address}`

## Review Focus

- Blend has no free cash: nothing moves and the order stays open (Task 2, `no_free_cash_leaves_order_open`).
- The price feed fails or returns nonsense: the bot fills nothing (Task 4).
- Two bots fill the same order: the second fails cleanly and keeps running (Task 4).
- A wallet has no test USDC: a plain message, not a raw error (Task 5).
- A price is typed badly: it is refused before signing (Task 5).

---

### Task 1: Prove Blend on testnet

Throwaway script, not committed: testnet account from friendbot, test USDC from the faucet, deposit 10 USDC into the pool, withdraw it.

- [ ] Both transactions succeed and the USDC comes back.

### Task 2: The contract and its tests

**Files:**
- Create: `contracts/limit-order/src/lib.rs`
- Test: `contracts/limit-order/src/test.rs`

**Interfaces (produces):**

```rust
enum Status { Open, Filled, Cancelled }
struct Order { owner: Address, usdc_amount: i128, xlm_amount: i128, shares: i128, status: Status }
enum Error { BadAmount = 1, NotFound = 2, NotOpen = 3, Shortfall = 4 }

fn __constructor(env, pool: Address, usdc: Address, xlm: Address)
fn place(env, owner: Address, usdc_amount: i128, xlm_amount: i128) -> Result<u32, Error>
fn fill(env, id: u32, filler: Address) -> Result<(), Error>
fn cancel(env, id: u32) -> Result<(), Error>
fn order(env, id: u32) -> Result<Order, Error>
fn value(env, id: u32) -> Result<i128, Error>  // USDC it is worth now; 0 once closed
fn count(env) -> u32
```

Events: `Placed`, `Filled`, `Cancelled`. Waiting orders get their storage lifetime extended.

How it talks to Blend:
- **Place:** pull the USDC in, approve the pool, call `submit_with_allowance`. The order's shares are the supply position after minus before.
- **Value:** shares × `b_rate` ÷ 10^12, rounded down.
- **Fill and cancel:** withdraw that value with `submit`. Rounding down means an order never burns another order's shares.
- **Fill:** refuse if the withdrawal is more than 10 stroops short. The filler gets up to the deposit; the owner gets the XLM and the rest.

Tests run against a real Blend pool (`BlendFixture`, mock price oracle from sep-40-oracle 1.4.0). A borrower makes interest accrue and the clock moves 30 days. Orders are 100 USDC for 500 XLM.

| Test | Passes when |
| --- | --- |
| `place_lends_usdc_to_blend` | the contract holds 0 USDC and the pool position equals the order's shares |
| `fill_pays_xlm_and_interest` | owner gets exactly 500 XLM plus interest above 0; filler gets exactly 100 USDC |
| `cancel_returns_usdc_and_interest` | owner gets back more than 100 USDC |
| `orders_stay_separate` | after one fill, the other order is still worth its deposit |
| `each_call_needs_its_signer` | only the owner cancels; the filler signs a fill |
| `an_order_closes_once` | a second fill or cancel returns `NotOpen` |
| `refuses_bad_amounts` | under 1 USDC or 0 XLM returns `BadAmount` |
| `rounding_rule` | 10 stroops short passes, 11 fails |
| `no_free_cash_leaves_order_open` | with the pool borrowed out, cancel fails and the order stays open |

- [ ] `cargo test` passes and the WASM builds.

### Task 3: Deploy

**Files:**
- Create: `scripts/src/config.ts`, `scripts/src/deploy.ts`, `deployments/testnet.json`

`deploy.ts` uploads the WASM, creates the contract and writes `deployments/testnet.json`.

- [ ] `count()` answers 0 on testnet.

### Task 4: Filler bot and demo

**Files:**
- Create: `scripts/src/orders.ts`, `scripts/src/faucet.ts`, `scripts/src/keeper.ts`, `scripts/src/demo.ts`

**Interfaces:**
- `orders.ts`: `place`, `fill`, `cancel`, `getOrder`, `value`, `count`, through the SDK's contract client.
- `faucet.ts`: `getTestUsdc(keypair)`.
- `keeper.ts`: `shouldFill(limit: number, market: number, marginBps = 30): boolean`. True only when the market price is a real number above 0 and at or below limit × (1 − margin). The price comes from CoinGecko; `--price` overrides it and `--once` runs one pass. A failed fill is logged and the bot carries on.
- `demo.ts` (`npm run demo`): makes the accounts, places 10 USDC for 50 XLM and 5 USDC for 25 XLM, shows what was earned, fills the first at `--price 0.19`, cancels the second and prints explorer links.

Tests: 0.19 against a 0.20 limit fills. 0.20, 0, a negative or a missing price does not. A lost race does not stop the bot.

- [ ] The demo ends with one filled and one cancelled order on testnet.

### Task 5: Web page

**Files:**
- Create: `web/app/page.tsx`, `web/app/api/faucet/route.ts`

One page: connect Freighter, get test USDC, place an order from an amount and a price, see what each order has earned, cancel.

- The faucet button goes through our own `/api/faucet` route.
- `toStroops(text: string): bigint` rejects empty, zero, negative and more than 7 decimals. It has tests.
- A wallet with no test USDC sees a plain message and the faucet button.

- [ ] An order is placed and cancelled with Freighter on testnet.

### Task 6: README and submission

The README says what it is, who it is for, how to run it, what is mocked and what the known limits are. It lists the contract ID and transaction hashes. `AGENTS.md` repeats the run steps.

- [ ] A fresh clone passes the tests and runs the demo, and the submission text is written.
