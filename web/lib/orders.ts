// Batched read-only access to the deployed limit-order Soroban contract (shared by / and /trade).
import { rpc } from "@stellar/stellar-sdk";
import { OPEN, type Order } from "../../common/contract.ts";
import {
  type LedgerReader,
  type RateReader,
  orderValueFromRate,
  readBlendSupplyRate,
  readContractMeta,
  readOrdersBatch,
} from "../../common/ledger.ts";
import { BLEND_POOL, RPC_URL, USDC } from "../../common/network.ts";
import deployment from "../../deployments/testnet.json";

export type OrderRow = { id: number; order: Order; value: bigint };

const rpcServer = new rpc.Server(RPC_URL);
// Filled and cancelled orders never change on-chain, so cache them once read.
const closedCache = new Map<number, OrderRow>();

/**
 * Reads every live order on a contract newest-first using batched getLedgerEntries calls
 * (up to 200 orders per RPC request) plus a single Blend get_reserve simulation when open orders exist.
 */
export async function readOrdersFromLedger(
  server: LedgerReader & RateReader,
  contractId: string,
  options: {
    cache?: Map<number, OrderRow>;
    fallbackPool?: string;
    fallbackUsdc?: string;
  } = {},
): Promise<OrderRow[]> {
  const cache = options.cache ?? closedCache;
  const meta = await readContractMeta(server, contractId);
  if (meta.count === 0) return [];

  const allIds = Array.from({ length: meta.count }, (_, i) => meta.count - i);
  const uncachedIds = allIds.filter((id) => !cache.has(id));
  const fetched = uncachedIds.length > 0 ? await readOrdersBatch(server, contractId, uncachedIds) : new Map<number, Order>();

  let hasOpen = false;
  for (const order of fetched.values()) {
    if (order.status === OPEN) {
      hasOpen = true;
      break;
    }
  }

  let bRate: bigint | undefined;
  if (hasOpen) {
    const poolId = meta.pool ?? options.fallbackPool ?? BLEND_POOL;
    const usdcId = meta.usdc ?? options.fallbackUsdc ?? USDC;
    bRate = await readBlendSupplyRate(server, poolId, usdcId);
  }

  const rows: OrderRow[] = [];
  for (const id of allIds) {
    const cached = cache.get(id);
    if (cached) {
      rows.push(cached);
      continue;
    }
    const order = fetched.get(id);
    if (!order) continue;
    const value = order.status === OPEN && bRate !== undefined ? orderValueFromRate(order.shares, bRate) : 0n;
    const row: OrderRow = { id, order, value };
    if (order.status !== OPEN) cache.set(id, row);
    rows.push(row);
  }
  return rows;
}

/** Reads every order on the deployed testnet contract, newest first, with live Blend value for open ones. */
export async function readAllOrders(): Promise<OrderRow[]> {
  return readOrdersFromLedger(rpcServer, deployment.contractId, {
    cache: closedCache,
    fallbackPool: deployment.pool,
    fallbackUsdc: deployment.usdc,
  });
}
