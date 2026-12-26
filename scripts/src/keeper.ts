// The filler bot: fills an open order when the market price of XLM is below the order's limit.
//   npm run keeper                      watch the public price
//   npm run keeper -- --price 0.19      use a fixed price (testnet demos)
//   npm run keeper -- --once            look once, then stop
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { rpc } from "@stellar/stellar-sdk";
import { RPC_URL, ensureFunded, loadOrCreateKeypair } from "./config.ts";
import { ensureUsdcTrustline } from "./faucet.ts";
import { OPEN, type Order, connect } from "./orders.ts";

const PRICE_URL = "https://api.coingecko.com/api/v3/simple/price?ids=stellar&vs_currencies=usd";

export type Book = {
  count(): Promise<number>;
  getOrder(id: number): Promise<Order>;
  fill(id: number): Promise<string>;
};

/**
 * True when XLM can be bought on the market below the order's limit, by at least the margin.
 * A price that is missing or is not a positive number never fills.
 */
export function shouldFill(limit: number, market: number | undefined, marginBps = 30): boolean {
  if (market === undefined || !Number.isFinite(market) || market <= 0) return false;
  return market <= limit * (1 - marginBps / 10_000);
}

/** Looks at each order once and fills those in reach. One failed order never stops the rest. */
export async function runPass(
  book: Book,
  price: number,
  options: { ids?: number[]; log?: (line: string) => void } = {},
): Promise<{ id: number; tx: string }[]> {
  const log = options.log ?? console.log;
  if (!(price > 0)) {
    log("no usable price, so nothing is filled");
    return [];
  }
  const ids = options.ids ?? Array.from({ length: await book.count() }, (_, i) => i + 1);
  const filled: { id: number; tx: string }[] = [];
  for (const id of ids) {
    try {
      const order = await book.getOrder(id);
      if (order.status !== OPEN) continue;
      // Both amounts have 7 decimals, so their ratio is USDC per XLM.
      if (!shouldFill(Number(order.usdc_amount) / Number(order.xlm_amount), price)) continue;
      filled.push({ id, tx: await book.fill(id) });
      log(`order ${id}: filled`);
    } catch (error) {
      log(`order ${id}: not filled, carrying on (${(error as Error).message.split("\n")[0]})`);
    }
  }
  return filled;
}

/** The XLM price in US dollars, or NaN when the feed fails or answers nonsense. */
export async function fetchXlmPrice(fetcher: (url: string) => Promise<Response> = fetch): Promise<number> {
  try {
    const response = await fetcher(PRICE_URL);
    if (!response.ok) return Number.NaN;
    const price = ((await response.json()) as { stellar?: { usd?: unknown } } | null)?.stellar?.usd;
    return typeof price === "number" && price > 0 ? price : Number.NaN;
  } catch {
    return Number.NaN;
  }
}

async function main() {
  const { values } = parseArgs({ options: { price: { type: "string" }, once: { type: "boolean" } } });
  const fixed = values.price === undefined ? undefined : Number(values.price);
  if (fixed !== undefined && !(fixed > 0)) throw new Error("--price must be a number above 0");

  const server = new rpc.Server(RPC_URL);
  const filler = loadOrCreateKeypair("filler");
  await ensureFunded(server, filler.publicKey());
  await ensureUsdcTrustline(server, filler);
  const book = await connect(filler);
  console.log(`filling as ${filler.publicKey()}`);

  do {
    const price = fixed ?? (await fetchXlmPrice());
    console.log(`XLM price: ${price > 0 ? price : "unavailable"}`);
    try {
      await runPass(book, price);
    } catch (error) {
      console.log(`could not read the orders (${(error as Error).message.split("\n")[0]})`);
    }
    if (!values.once) await sleep(15_000);
  } while (!values.once);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
