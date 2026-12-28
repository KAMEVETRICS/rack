// Pure planner for Earn Ladder: splits one USDC budget into independent earning limit orders across a price range.
import { UNIT, toStroops, xlmForPrice } from "../../common/amounts.ts";
import { overpays } from "./view.ts";

export type LadderRung = {
  index: number;
  usdc: bigint;
  xlm: bigint;
  /** Target limit price in stroops (USDC per XLM). */
  limitStroops: bigint;
  /** Target limit price as a number. */
  limitPrice: number;
  /** Percentage below live market price, or NaN if market unavailable. */
  discountPct: number;
};

export type LadderPlan = {
  rungs: LadderRung[];
  totalUsdc: bigint;
  totalXlm: bigint;
  avgPrice: number;
};

/**
 * Plans `count` (2..5) independent buy limit orders evenly spaced from `topPriceText` down to `bottomPriceText`.
 * Every rung meets the contract's 1 USDC minimum and sits below live market price when available.
 */
export function planLadder(
  totalUsdcText: string,
  topPriceText: string,
  bottomPriceText: string,
  count: number,
  market: number,
): LadderPlan | { problem: string } {
  if (!Number.isInteger(count) || count < 2 || count > 5) {
    return { problem: "Choose between 2 and 5 ladder rungs." };
  }
  let totalUsdc: bigint;
  let topPrice: bigint;
  let bottomPrice: bigint;
  try {
    totalUsdc = toStroops(totalUsdcText);
  } catch (error) {
    return { problem: `Total USDC: ${(error as Error).message}` };
  }
  try {
    topPrice = toStroops(topPriceText);
  } catch (error) {
    return { problem: `Top price: ${(error as Error).message}` };
  }
  try {
    bottomPrice = toStroops(bottomPriceText);
  } catch (error) {
    return { problem: `Bottom price: ${(error as Error).message}` };
  }
  if (totalUsdc < BigInt(count) * UNIT) {
    return { problem: `A ${count}-rung ladder needs at least ${count} USDC (1 USDC minimum per order).` };
  }
  if (topPrice <= bottomPrice) {
    return { problem: "Top price must be higher than bottom price." };
  }
  if (overpays(topPrice, market)) {
    return { problem: `Top price must be below Market ($${market.toFixed(4)}).` };
  }

  const baseUsdc = totalUsdc / BigInt(count);
  const remainder = totalUsdc - baseUsdc * BigInt(count);
  const span = topPrice - bottomPrice;
  const rungs: LadderRung[] = [];
  let totalXlm = 0n;

  for (let i = 0; i < count; i++) {
    const usdc = i === 0 ? baseUsdc + remainder : baseUsdc;
    const limitStroops = topPrice - (span * BigInt(i)) / BigInt(count - 1);
    const xlm = xlmForPrice(usdc, limitStroops);
    const limitPrice = Number(usdc) / Number(xlm);
    const discountPct = market > 0 ? 100 * (1 - limitPrice / market) : Number.NaN;
    totalXlm += xlm;
    rungs.push({ index: i + 1, usdc, xlm, limitStroops, limitPrice, discountPct });
  }

  return {
    rungs,
    totalUsdc,
    totalXlm,
    avgPrice: Number(totalUsdc) / Number(totalXlm),
  };
}
