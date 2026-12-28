// Batched read-only access to Soroban contract storage via getLedgerEntries (up to 200 keys per RPC call).
import { Account, Address, Operation, TransactionBuilder, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { NETWORK_PASSPHRASE } from "./network.ts";

export type LedgerOrder = {
  owner: string;
  usdc_amount: bigint;
  xlm_amount: bigint;
  shares: bigint;
  status: number;
};

export type ContractInstanceMeta = {
  count: number;
  pool?: string;
  usdc?: string;
  xlm?: string;
};

export type LedgerReader = Pick<rpc.Server, "getLedgerEntries">;
export type RateReader = Pick<rpc.Server, "simulateTransaction">;

/** Soroban RPC getLedgerEntries accepts up to 200 keys in a single request. */
export const MAX_LEDGER_KEYS = 200;
/** Blend v2 b_rate uses 12 decimals (matches RATE_SCALE in contracts/limit-order/src/lib.rs). */
export const BLEND_RATE_SCALE = 1_000_000_000_000n;

const BATCH_CONCURRENCY = 4;
const SIMULATION_SOURCE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

export function instanceLedgerKey(contractId: string): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
    }),
  );
}

export function orderLedgerKey(contractId: string, id: number): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Order"), xdr.ScVal.scvU32(id)]),
      durability: xdr.ContractDataDurability.persistent,
    }),
  );
}

/** Extracts DataKey::{Count, Pool, Usdc, Xlm} from the contract instance ledger entry. */
export function decodeInstanceMeta(entry: xdr.LedgerEntryData): ContractInstanceMeta {
  if (entry.type !== "contractData") {
    throw new Error(`unexpected ledger entry for contract instance: ${entry.type}`);
  }
  const cd = entry.value as xdr.ContractDataEntry;
  if (cd.val.type !== "scvContractInstance") {
    throw new Error(`unexpected contract data value for instance: ${cd.val.type}`);
  }
  const instance = cd.val.value as xdr.ScContractInstance;
  const meta: ContractInstanceMeta = { count: 0 };
  for (const item of instance.storage ?? []) {
    const key = scValToNative(item.key);
    const variant = Array.isArray(key) ? key[0] : key;
    const val = scValToNative(item.val);
    if (variant === "Count" && typeof val === "number" && Number.isInteger(val) && val >= 0) {
      meta.count = val;
    } else if (variant === "Pool" && typeof val === "string") {
      meta.pool = val;
    } else if (variant === "Usdc" && typeof val === "string") {
      meta.usdc = val;
    } else if (variant === "Xlm" && typeof val === "string") {
      meta.xlm = val;
    }
  }
  return meta;
}

/** Decodes a persistent DataKey::Order(id) ledger entry into its order id and Order struct. */
export function decodeOrderEntry(entry: xdr.LedgerEntryData): { id: number; order: LedgerOrder } | undefined {
  if (entry.type !== "contractData") return undefined;
  const cd = entry.value as xdr.ContractDataEntry;
  if (cd.key.type === "scvLedgerKeyContractInstance") return undefined;
  const key = scValToNative(cd.key);
  if (!Array.isArray(key) || key[0] !== "Order" || typeof key[1] !== "number" || !Number.isInteger(key[1])) {
    return undefined;
  }
  const raw = scValToNative(cd.val) as Record<string, unknown> | null;
  if (
    !raw ||
    typeof raw.owner !== "string" ||
    typeof raw.usdc_amount !== "bigint" ||
    typeof raw.xlm_amount !== "bigint" ||
    typeof raw.shares !== "bigint" ||
    typeof raw.status !== "number"
  ) {
    return undefined;
  }
  return {
    id: key[1],
    order: {
      owner: raw.owner,
      usdc_amount: raw.usdc_amount,
      xlm_amount: raw.xlm_amount,
      shares: raw.shares,
      status: raw.status,
    },
  };
}

/** Mirrors contracts/limit-order/src/lib.rs value_of: floor(shares * b_rate / 10^12). */
export function orderValueFromRate(shares: bigint, bRate: bigint): bigint {
  if (shares <= 0n || bRate <= 0n) return 0n;
  return (shares * bRate) / BLEND_RATE_SCALE;
}

/** Reads contract instance metadata (count, pool, usdc, xlm) in one getLedgerEntries call. */
export async function readContractMeta(server: LedgerReader, contractId: string): Promise<ContractInstanceMeta> {
  const { entries } = await server.getLedgerEntries(instanceLedgerKey(contractId));
  const first = entries[0]?.val;
  if (!first) throw new Error(`contract instance not found: ${contractId}`);
  return decodeInstanceMeta(first);
}

/** Batch-reads Order(id) entries directly from ledger state in chunks of up to 200 keys per RPC call. */
export async function readOrdersBatch(
  server: LedgerReader,
  contractId: string,
  ids: number[],
): Promise<Map<number, LedgerOrder>> {
  const unique = Array.from(new Set(ids.filter((id) => Number.isInteger(id) && id > 0)));
  const out = new Map<number, LedgerOrder>();
  if (unique.length === 0) return out;

  const chunks: number[][] = [];
  for (let i = 0; i < unique.length; i += MAX_LEDGER_KEYS) {
    chunks.push(unique.slice(i, i + MAX_LEDGER_KEYS));
  }

  let cursor = 0;
  const workers = Array.from({ length: Math.min(BATCH_CONCURRENCY, chunks.length) }, async () => {
    while (cursor < chunks.length) {
      const chunk = chunks[cursor++]!;
      const keys = chunk.map((id) => orderLedgerKey(contractId, id));
      const { entries } = await server.getLedgerEntries(...keys);
      for (const entry of entries) {
        const decoded = decodeOrderEntry(entry.val);
        if (decoded) out.set(decoded.id, decoded.order);
      }
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * Fetches Blend v2's current accrued USDC b_rate via a single lightweight simulateTransaction call,
 * avoiding both Blend WASM spec downloads and per-order value(id) simulations.
 */
export async function readBlendSupplyRate(
  server: RateReader,
  poolId: string,
  usdcId: string,
  networkPassphrase = NETWORK_PASSPHRASE,
): Promise<bigint> {
  const tx = new TransactionBuilder(new Account(SIMULATION_SOURCE, "0"), {
    fee: "100",
    networkPassphrase,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: poolId,
        function: "get_reserve",
        args: [new Address(usdcId).toScVal()],
      }),
    )
    .setTimeout(30)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
    const detail = "error" in sim ? String(sim.error) : "missing simulation result";
    throw new Error(`Blend get_reserve simulation failed: ${detail}`);
  }
  const reserve = scValToNative(sim.result.retval) as { data?: { b_rate?: unknown } } | null;
  const bRate = reserve?.data?.b_rate;
  if (typeof bRate !== "bigint" || bRate <= 0n) {
    throw new Error("Blend get_reserve returned an invalid b_rate");
  }
  return bRate;
}
