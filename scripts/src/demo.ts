// One command on testnet: two orders are placed, the bot fills one, the owner cancels the other.
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair, rpc } from "@stellar/stellar-sdk";
import { ensureFunded, usdcBalance } from "../../common/account.ts";
import { UNIT, formatAmount } from "../../common/amounts.ts";
import { RPC_URL, explorer } from "../../common/network.ts";
import { loadOrCreateKeypair, readDeployment } from "./config.ts";
import { ensureUsdcTrustline, getTestUsdc } from "./faucet.ts";
import { runPass } from "./keeper.ts";
import { CANCELLED, FILLED, connect } from "./orders.ts";

const link = (tx: string) => explorer("tx", tx);

const server = new rpc.Server(RPC_URL);
const owner = loadOrCreateKeypair("owner");
const filler = loadOrCreateKeypair("filler");

async function balances(account: Keypair) {
  const entry = await server.getAccountEntry(account.publicKey());
  return { xlm: BigInt(entry.balance.toString()), usdc: (await usdcBalance(server, account.publicKey())) ?? 0n };
}

console.log(`contract ${explorer("contract", readDeployment().contractId)}`);
console.log(`owner    ${owner.publicKey()}\nfiller   ${filler.publicKey()}\n`);
await ensureFunded(server, owner.publicKey());
await ensureFunded(server, filler.publicKey());
if (((await usdcBalance(server, owner.publicKey())) ?? 0n) < 15n * UNIT) {
  console.log(`claimed test USDC from Blend's faucet\n  ${link(await getTestUsdc(owner, server))}`);
}
await ensureUsdcTrustline(server, filler);

const asOwner = await connect(owner);
const asFiller = await connect(filler);

const first = await asOwner.place(10n * UNIT, 100n * UNIT);
console.log(`order ${first.id}: 10 USDC for 100 XLM (0.10 per XLM)\n  ${link(first.tx)}`);
const second = await asOwner.place(5n * UNIT, (625n * UNIT) / 10n);
console.log(`order ${second.id}: 5 USDC for 62.5 XLM (0.08 per XLM)\n  ${link(second.tx)}`);

console.log("\nboth orders are lent on Blend; waiting 30 seconds");
await sleep(30_000);
for (const { id } of [first, second]) {
  const order = await asOwner.getOrder(id);
  const value = await asOwner.value(id);
  console.log(`order ${id}: worth ${formatAmount(value)} USDC, earned ${formatAmount(value - order.usdc_amount)} so far`);
}

console.log("\nthe bot looks once, with XLM at 0.095: only the first order's price is reached");
const before = await balances(owner);
const filled = await runPass(asFiller, 0.095, { ids: [first.id, second.id] });
for (const { id, tx } of filled) console.log(`  order ${id}: ${link(tx)}`);
const after = await balances(owner);
console.log(`the owner received ${formatAmount(after.xlm - before.xlm)} XLM and ${formatAmount(after.usdc - before.usdc)} USDC of interest`);

console.log(`\nthe owner cancels order ${second.id}`);
const cancelTx = await asOwner.cancel(second.id);
const returned = (await balances(owner)).usdc - after.usdc;
console.log(`  ${link(cancelTx)}\nthe owner got back ${formatAmount(returned)} USDC`);

const statuses = [(await asOwner.getOrder(first.id)).status, (await asOwner.getOrder(second.id)).status];
if (statuses[0] !== FILLED || statuses[1] !== CANCELLED) {
  throw new Error(`expected one filled and one cancelled order, but their statuses are ${statuses}`);
}
console.log("\ndone: one order filled, one cancelled");
