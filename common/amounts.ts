// Token amounts are whole stroops: 7 decimals.
export const UNIT = 10_000_000n;

/** A stroop amount as text, with all 7 decimals. */
export function formatAmount(stroops: bigint): string {
  const size = stroops < 0n ? -stroops : stroops;
  const fraction = (size % UNIT).toString().padStart(7, "0");
  return `${stroops < 0n ? "-" : ""}${size / UNIT}.${fraction}`;
}
