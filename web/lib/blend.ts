// Reads real Blend v2 USDC reserve state on Stellar testnet and computes supply APY, status & liquidity.
import { contract } from "@stellar/stellar-sdk";
import { BLEND_POOL, NETWORK_PASSPHRASE, RPC_URL, USDC } from "../../common/network.ts";

export type BlendPoolStatus = "Active" | "On ice" | "Frozen";

export type BlendReserveInput = {
  config: {
    decimals: number;
    util: number;
    max_util: number;
    r_base: number;
    r_one: number;
    r_two: number;
    r_three: number;
  };
  data: {
    b_rate: bigint;
    d_rate: bigint;
    ir_mod: bigint;
    b_supply: bigint;
    d_supply: bigint;
  };
};

export type BlendPoolStats = {
  /** Annualized variable supply APY as a percentage (e.g. 4.82 for 4.82%). */
  supplyApyPct: number;
  /** Annualized supply APR as a percentage before compounding. */
  supplyAprPct: number;
  /** Utilization percentage (0..100). */
  utilizationPct: number;
  /** Total USDC supplied in the Blend reserve (human units). */
  totalSuppliedUsdc: number;
  /** Free USDC currently withdrawable from the Blend reserve (human units). */
  availableUsdc: number;
  /** Blend pool operational status (0/1 Active, 2/3 On ice, 4/5 Frozen). */
  status: BlendPoolStatus;
};

const RATE_7 = 1e7;
const RATE_12 = 1e12;

export function decodePoolStatus(statusCode: number): BlendPoolStatus {
  if (statusCode <= 1) return "Active";
  if (statusCode <= 3) return "On ice";
  return "Frozen";
}

/** Computes Blend v2 variable supply APR/APY, status, and liquidity from on-chain reserve data. */
export function computeBlendStats(
  reserve: BlendReserveInput,
  bstopRateRaw: number,
  statusCode = 0,
): BlendPoolStats {
  const scale = 10 ** (reserve.config.decimals || 7);
  const totalSuppliedUsdc = (Number(reserve.data.b_supply) * Number(reserve.data.b_rate)) / RATE_12 / scale;
  const totalBorrowedUsdc = (Number(reserve.data.d_supply) * Number(reserve.data.d_rate)) / RATE_12 / scale;
  const availableUsdc = Math.max(0, totalSuppliedUsdc - totalBorrowedUsdc);

  const curUtil = totalSuppliedUsdc > 0 ? Math.min(1, totalBorrowedUsdc / totalSuppliedUsdc) : 0;
  const targetUtil = Number(reserve.config.util) / RATE_7;
  const rBase = Number(reserve.config.r_base) / RATE_7;
  const rOne = Number(reserve.config.r_one) / RATE_7;
  const rTwo = Number(reserve.config.r_two) / RATE_7;
  const rThree = Number(reserve.config.r_three) / RATE_7;
  const irMod = Number(reserve.data.ir_mod) / RATE_7;
  const bstopTake = Math.min(1, Math.max(0, Number(bstopRateRaw) / RATE_7));

  let borrowApr = 0;
  if (curUtil <= targetUtil) {
    const slope = targetUtil > 0 ? (curUtil / targetUtil) * rOne : 0;
    borrowApr = (rBase + slope) * irMod;
  } else if (curUtil <= 0.95) {
    const denom = Math.max(0.0001, 0.95 - targetUtil);
    borrowApr = (rBase + rOne + ((curUtil - targetUtil) / denom) * rTwo) * irMod;
  } else {
    borrowApr = (rBase + rOne + rTwo) * irMod + ((curUtil - 0.95) / 0.05) * rThree;
  }

  const supplyApr = Math.max(0, borrowApr * curUtil * (1 - bstopTake));
  const supplyApy = Math.pow(1 + supplyApr / 365, 365) - 1;

  return {
    supplyApyPct: supplyApy * 100,
    supplyAprPct: supplyApr * 100,
    utilizationPct: curUtil * 100,
    totalSuppliedUsdc,
    availableUsdc,
    status: decodePoolStatus(statusCode),
  };
}

type BlendPoolMethods = {
  get_reserve(args: { asset: string }): Promise<contract.AssembledTransaction<BlendReserveInput>>;
  get_config(): Promise<contract.AssembledTransaction<{ bstop_rate: number; status: number }>>;
};

let poolClient: Promise<contract.Client & BlendPoolMethods> | undefined;

function getPoolClient() {
  poolClient ??= contract.Client.from<BlendPoolMethods>({
    contractId: BLEND_POOL,
    rpcUrl: RPC_URL,
    networkPassphrase: NETWORK_PASSPHRASE,
  }).catch((error) => {
    poolClient = undefined;
    throw error;
  });
  return poolClient;
}

/** Reads the live Blend v2 testnet USDC reserve and computes supply APY, status & liquidity. */
export async function fetchBlendReserve(): Promise<BlendPoolStats | null> {
  try {
    const client = await getPoolClient();
    const [reserveTx, configTx] = await Promise.all([
      client.get_reserve({ asset: USDC }),
      client.get_config(),
    ]);
    return computeBlendStats(reserveTx.result, configTx.result.bstop_rate, configTx.result.status);
  } catch {
    return null;
  }
}
