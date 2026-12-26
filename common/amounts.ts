// Token amounts are whole stroops: 7 decimals.
export const UNIT = 10_000_000n;

/** A stroop amount as text, with all 7 decimals. */
export function formatAmount(stroops: bigint): string {
  const size = stroops < 0n ? -stroops : stroops;
  const fraction = (size % UNIT).toString().padStart(7, "0");
  return `${stroops < 0n ? "-" : ""}${size / UNIT}.${fraction}`;
}

/** Reads an amount a person typed. Throws a plain sentence when it is not usable. */
export function toStroops(text: string): bigint {
  const typed = text.trim();
  if (typed === "") throw new Error("Enter an amount.");
  if (typed.startsWith("-")) throw new Error("The amount must be more than 0.");
  const [, whole = "", fraction = ""] = /^(\d*)(?:\.(\d*))?$/.exec(typed) ?? [];
  if (whole === "" && fraction === "") throw new Error("Use digits and a dot, like 12.5.");
  if (fraction.length > 7) throw new Error("Use at most 7 decimal places.");
  const stroops = BigInt(whole || "0") * UNIT + BigInt(fraction.padEnd(7, "0"));
  if (stroops === 0n) throw new Error("The amount must be more than 0.");
  return stroops;
}

/** The XLM to ask for `usdc` at `price` USDC each (both in stroops), rounded up. */
export function xlmForPrice(usdc: bigint, price: bigint): bigint {
  return (usdc * UNIT + price - 1n) / price;
}
