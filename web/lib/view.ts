// What the page says and checks, kept apart from the screen so that it can be tested.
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

export function plainError(error: unknown): string {
  if (error instanceof Problem) return error.message;
  const message = (error as { message?: string } | null)?.message ?? String(error);
  if (/reject|declin/i.test(message)) return "You declined it in your wallet, so nothing was sent.";
  if (message.startsWith("refused: ")) return message.slice("refused: ".length);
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
