// Read-only access to the deployed limit-order Soroban contract (shared by / and /trade).
import { OPEN, type Order, connectContract } from "../../common/contract.ts";
import deployment from "../../deployments/testnet.json";

export type OrderRow = { id: number; order: Order; value: bigint };

const MAX_CONCURRENCY = 4;

let reading: ReturnType<typeof connectContract> | undefined;
// Filled and cancelled orders never change on-chain, so cache them once read.
const closedCache = new Map<number, OrderRow>();

export function orderReader() {
  reading ??= connectContract(deployment.contractId).catch((error) => {
    reading = undefined;
    throw error;
  });
  return reading;
}

async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx]!);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Reads every order on the deployed testnet contract, newest first, with live Blend value for open ones. */
export async function readAllOrders(): Promise<OrderRow[]> {
  const contract = await orderReader();
  const total = await contract.count();
  const ids = Array.from({ length: total }, (_, i) => total - i);
  return mapLimited(ids, MAX_CONCURRENCY, async (id) => {
    const cached = closedCache.get(id);
    if (cached) return cached;
    const order = await contract.getOrder(id);
    const value = order.status === OPEN ? await contract.value(id) : 0n;
    const row: OrderRow = { id, order, value };
    if (order.status !== OPEN) closedCache.set(id, row);
    return row;
  });
}
