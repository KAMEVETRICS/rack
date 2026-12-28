// The filler bot: fills an open order when the market price of XLM is below the order's limit.
//   npm run keeper                                    watch CoinGecko (sanity-checked against Stellar DEX)
//   npm run keeper -- --price 0.095                   use a fixed price (testnet demos)
//   npm run keeper -- --max-xlm 500 --once            cap total XLM spent in a single pass
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { rpc } from "@stellar/stellar-sdk";
import { ensureFunded } from "../../common/account.ts";
import { UNIT, toStroops } from "../../common/amounts.ts";
import { RPC_URL } from "../../common/network.ts";
import { fetchStellarDexPrice, fetchXlmPrice, verifiedPrice } from "../../common/price.ts";
import { loadOrCreateKeypair } from "./config.ts";
import { ensureUsdcTrustline } from "./faucet.ts";
import { OPEN, type Order, connect } from "./orders.ts";

export type Book = {
  count(): Promise<number>;
  getOrder(id: number): Promise<Order>;
  getOrders?(ids: number[]): Promise<Map<number, Order>>;
  fill(id: number): Promise<string>;
};

const BPS = 10_000n;

/**
 * True when XLM can be bought on the market below the order's limit, by at least the margin.
 * A price that is missing or is not a positive number never fills.
 */
export function shouldFill(limit: number, market: number | undefined, marginBps = 30): boolean {
  if (market === undefined || !Number.isFinite(market) || market <= 0) return false;
  return market <= limit * (1 - marginBps / 10_000);
}

/**
 * Exact BigInt comparison for order fill eligibility, avoiding float precision loss on large i128 amounts.
 * Checks: market <= (usdcAmount / xlmAmount) * (1 - marginBps / 10_000).
 */
export function shouldFillOrder(
  usdcAmount: bigint,
  xlmAmount: bigint,
  market: number | undefined,
  marginBps = 30,
): boolean {
  if (
    usdcAmount <= 0n ||
    xlmAmount <= 0n ||
    market === undefined ||
    !Number.isFinite(market) ||
    market <= 0 ||
    marginBps < 0 ||
    marginBps >= 10_000
  ) {
    return false;
  }
  const scaledMarket = Math.ceil(market * Number(UNIT));
  if (!Number.isSafeInteger(scaledMarket) || scaledMarket <= 0) return false;
  const marketStroops = BigInt(scaledMarket);
  return marketStroops * xlmAmount * BPS <= usdcAmount * UNIT * (BPS - BigInt(marginBps));
}

/** Looks at each order once and fills those in reach. One failed order never stops the rest. */
export async function runPass(
  book: Book,
  price: number,
  options: {
    ids?: number[];
    closedIds?: Set<number>;
    maxXlm?: bigint;
    log?: (line: string) => void;
  } = {},
): Promise<{ id: number; tx: string }[]> {
  const log = options.log ?? console.log;
  if (!(price > 0) || !Number.isFinite(price)) {
    log("no usable price, so nothing is filled");
    return [];
  }
  const allIds = options.ids ?? Array.from({ length: await book.count() }, (_, i) => i + 1);
  const pendingIds = allIds.filter((id) => !options.closedIds?.has(id));
  if (pendingIds.length === 0) {
    log("no open orders");
    return [];
  }

  const batched = book.getOrders ? await book.getOrders(pendingIds) : undefined;
  const filled: { id: number; tx: string }[] = [];
  let spentXlm = 0n;
  let open = 0;
  let failed = 0;

  for (const id of pendingIds) {
    try {
      const order = batched ? batched.get(id) : await book.getOrder(id);
      if (!order) {
        failed++;
        log(`order ${id}: missing or archived, skipping`);
        continue;
      }
      if (order.status !== OPEN) {
        options.closedIds?.add(id);
        continue;
      }
      open++;
      if (!shouldFillOrder(order.usdc_amount, order.xlm_amount, price)) continue;
      if (options.maxXlm !== undefined && spentXlm + order.xlm_amount > options.maxXlm) {
        log(`order ${id}: skipped (exceeds --max-xlm spend cap)`);
        continue;
      }
      filled.push({ id, tx: await book.fill(id) });
      spentXlm += order.xlm_amount;
      options.closedIds?.add(id);
      log(`order ${id}: filled`);
    } catch (error) {
      failed++;
      log(`order ${id}: not filled, carrying on (${(error as Error).message.split("\n")[0]})`);
    }
  }
  if (filled.length === 0 && failed === 0) {
    log(open === 0 ? "no open orders" : `no open orders in reach (checked ${open})`);
  }
  return filled;
}

async function main() {
  const { values } = parseArgs({
    options: {
      price: { type: "string" },
      "max-xlm": { type: "string" },
      once: { type: "boolean" },
    },
  });
  const fixed = values.price === undefined ? undefined : Number(values.price);
  if (fixed !== undefined && !(fixed > 0)) throw new Error("--price must be a number above 0");
  const maxXlm = values["max-xlm"] === undefined ? undefined : toStroops(values["max-xlm"]);

  const server = new rpc.Server(RPC_URL);
  const filler = loadOrCreateKeypair("filler");
  await ensureFunded(server, filler.publicKey());
  await ensureUsdcTrustline(server, filler);
  const book = await connect(filler);
  const closedIds = new Set<number>();
  console.log(`filling as ${filler.publicKey()}`);

  do {
    let price: number;
    if (fixed !== undefined) {
      price = fixed;
    } else {
      const [gecko, dex] = await Promise.all([fetchXlmPrice(), fetchStellarDexPrice()]);
      price = verifiedPrice(gecko, dex);
      if (!(price > 0) && gecko > 0 && dex > 0) {
        console.log(`price feeds diverged (CoinGecko ${gecko} vs Stellar DEX ${dex}); pausing fills`);
      }
    }
    console.log(`XLM price: ${price > 0 ? price : "unavailable"}`);
    try {
      await runPass(book, price, { closedIds, maxXlm });
    } catch (error) {
      console.log(`could not read the orders (${(error as Error).message.split("\n")[0]})`);
    }
    if (!values.once) await sleep(15_000);
  } while (!values.once);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
