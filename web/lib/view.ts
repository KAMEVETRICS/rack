// What the page says and checks, kept apart from the screen so that it can be tested.
import { contract } from "@stellar/stellar-sdk";
import { UNIT, formatAmount, toStroops, xlmForPrice } from "../../common/amounts.ts";

/** Turning USDC into Blend shares and back can cost a few stroops. The contract allows 10. */
const ROUNDING = 10n;

export function readOrderForm(amount: string, price: string): { usdc: bigint; xlm: bigint } | { problem: string } {
  let usdc: bigint;
  let limit: bigint;
  try {
    usdc = toStroops(amount);
  } catch (error) {
    return { problem: `USDC to spend: ${(error as Error).message}` };
  }
  try {
    limit = toStroops(price);
  } catch (error) {
    return { problem: `Price per XLM: ${(error as Error).message}` };
  }
  if (usdc < UNIT) return { problem: "The smallest order is 1 USDC." };
  return { usdc, xlm: xlmForPrice(usdc, limit) };
}

/** What an order has earned. Rounding dust shows as 0; a real loss shows as one. */
export function earned(value: bigint, deposit: bigint): bigint {
  const difference = value - deposit;
  return difference < 0n && difference >= -ROUNDING ? 0n : difference;
}

/** A fill pays the typed price, so one that is not below today's is taken at once and overpays. */
export function overpays(price: bigint, market: number): boolean {
  return market > 0 && Number(price) / Number(UNIT) >= market;
}

/** The hint in the empty price field: about 10% under today's price. */
export function suggestPrice(market: number): string {
  return market > 0 ? (market * 0.9).toPrecision(3) : "0.10";
}

export function marketNote(price: bigint, market: number): string {
  if (!(market > 0)) return "";
  const now = `XLM costs about ${Number(market.toFixed(4))} USDC now.`;
  if (overpays(price, market)) return `${now} A fill pays your price, so choose a price below it.`;
  return `${now} Your price is ${(100 * (1 - Number(price) / Number(UNIT) / market)).toFixed(1)}% lower.`;
}

const WALLET_DECLINED = "You declined it in your wallet, so nothing was sent.";

/** Turns a wallet error into a plain message when the user declined the prompt. */
export function walletError(error: unknown): Error {
  if (error instanceof Problem) return error;
  const code = (error as { code?: unknown } | null)?.code;
  const message = (error as { message?: string } | null)?.message ?? String(error);
  if (code === -4 || /reject|declin/i.test(message)) return new Problem(WALLET_DECLINED);
  return new Error(message);
}

export function plainError(error: unknown): string {
  if (error instanceof Problem) return error.message;
  if (
    error instanceof contract.AssembledTransaction.Errors.UserRejected ||
    (error as { code?: unknown } | null)?.code === -4
  ) {
    return WALLET_DECLINED;
  }
  const message = (error as { message?: string } | null)?.message ?? String(error);
  if (message.startsWith("refused: ")) return message.slice("refused: ".length);
  if (/Error\(Contract, #13\)/.test(message)) {
    return "Your account has no test USDC trustline, so the USDC could not move. Add it in your wallet or click Get test USDC, then try again.";
  }
  // Token and Blend error codes: a balance is too low, or Blend has lent out its USDC.
  if (/Error\(Contract, #(10|12\d\d)\)/.test(message)) {
    return "The payment could not be made and nothing moved. Check your balance, or try again later: Blend may have lent out its USDC.";
  }
  return `Something went wrong: ${message.split("\n")[0]!.slice(0, 200)}`;
}

/** A message already written for the person using the page. */
export class Problem extends Error {}

/** A stroop amount without trailing zeros. */
export function short(stroops: bigint): string {
  return formatAmount(stroops).replace(/\.?0+$/, "");
}

/** The price an order pays per XLM, to 4 decimals. */
export function showPrice(usdc: bigint, xlm: bigint): string {
  return (Number(usdc) / Number(xlm)).toFixed(4).replace(/\.?0+$/, "");
}

/** Percentage below the current market price (positive = cheaper than market, negative = above market). */
export function discountPercent(price: bigint, market: number): number {
  if (!(market > 0)) return Number.NaN;
  return 100 * (1 - Number(price) / Number(UNIT) / market);
}

/** Formats a target price that sits `pctBelow`% under `market`, to 4 significant digits. */
export function priceForDiscount(market: number, pctBelow: number): string {
  if (!(market > 0) || !Number.isFinite(pctBelow) || pctBelow <= 0 || pctBelow >= 100) return "";
  const target = market * (1 - pctBelow / 100);
  return Number(target.toPrecision(4)).toString();
}

/** Estimates USDC yield for a deposit over `days` at a given variable APY percentage. */
export function estimateYieldUsdc(usdcStroops: bigint, apyPct: number, days: number): number {
  if (usdcStroops <= 0n || !(apyPct >= 0) || !(days > 0)) return Number.NaN;
  const principal = Number(usdcStroops) / Number(UNIT);
  const rate = apyPct / 100;
  return principal * (Math.pow(1 + rate, days / 365) - 1);
}

/** Compact currency formatting for market volume & pool liquidity. */
export function formatCompactUsd(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `$${(value / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `$${(value / 1e3).toFixed(2)}K`;
  return `$${value.toFixed(2)}`;
}

/** Formats an APY percentage cleanly (e.g. 4.82%). */
export function formatApy(apyPct: number | null | undefined): string {
  if (apyPct === null || apyPct === undefined || !Number.isFinite(apyPct)) return "—";
  return `${apyPct.toFixed(2)}%`;
}

export type HealthLevel = "ready" | "limited" | "waiting" | "shortfall" | "unknown";
export type OrderHealth = { level: HealthLevel; label: string; detail: string };

/** Estimates an open order's settlement liquidity health against live Blend reserve conditions. */
export function assessOrderHealth(
  valueStroops: bigint,
  depositStroops: bigint,
  blend: { status: "Active" | "On ice" | "Frozen"; utilizationPct: number; availableUsdc: number } | null,
): OrderHealth {
  if (valueStroops > 0n && valueStroops < depositStroops - ROUNDING) {
    return {
      level: "shortfall",
      label: "Principal shortfall",
      detail: "Current Blend value is below deposit; fills are refused until value recovers, though cancel returns what remains.",
    };
  }
  if (!blend) {
    return {
      level: "unknown",
      label: "Checking pool",
      detail: "Waiting for live Blend reserve liquidity.",
    };
  }
  const needUsdc = Number(valueStroops > 0n ? valueStroops : depositStroops) / Number(UNIT);
  if (blend.status === "Frozen") {
    return {
      level: "waiting",
      label: "Pool frozen",
      detail: "Blend pool is currently frozen; deposits and withdrawals are paused.",
    };
  }
  if (blend.availableUsdc < needUsdc) {
    return {
      level: "waiting",
      label: "Waiting for liquidity",
      detail: `Blend currently has ${formatCompactUsd(blend.availableUsdc)} free USDC, less than this order needs.`,
    };
  }
  if (blend.status === "On ice") {
    return {
      level: "limited",
      label: "Pool on ice",
      detail: "Blend pool is on ice (new borrowing disabled); withdrawals work while free USDC lasts.",
    };
  }
  if (blend.utilizationPct >= 88 || needUsdc > blend.availableUsdc * 0.1) {
    return {
      level: "limited",
      label: "Limited liquidity",
      detail: `Withdrawal works now (${formatCompactUsd(blend.availableUsdc)} free), but Blend utilization is ${blend.utilizationPct.toFixed(1)}%.`,
    };
  }
  return {
    level: "ready",
    label: "Ready to settle",
    detail: `Blend is active with ${formatCompactUsd(blend.availableUsdc)} free USDC covering this order.`,
  };
}

/** Effective USDC paid per XLM after subtracting earned Blend interest from the original deposit. */
export function effectiveEntryPrice(depositStroops: bigint, interestStroops: bigint, xlmStroops: bigint): number {
  if (xlmStroops <= 0n) return Number.NaN;
  const netCost = depositStroops > interestStroops ? depositStroops - interestStroops : 0n;
  return Number(netCost) / Number(xlmStroops);
}

/** Formats a price with enough precision (6–8 decimals) so small Blend yield savings are never rounded away. */
export function showPrecisePrice(price: number): string {
  if (!Number.isFinite(price)) return "—";
  const rounded6 = price.toFixed(6).replace(/\.?0+$/, "");
  // If a tiny interest saving rounded all the way back to a 4-decimal boundary (e.g. 0.09999996 -> 0.1), keep 8 decimals.
  if (Math.abs(Number(rounded6) - price) > 1e-9) {
    return price.toFixed(8).replace(/\.?0+$/, "");
  }
  return rounded6;
}
