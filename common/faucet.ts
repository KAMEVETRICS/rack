import { Asset, type Transaction, extractBaseAddress } from "@stellar/stellar-sdk";
import { USDC_ISSUER } from "./network.ts";

/**
 * Blend's faucet builds the transaction and we sign it, so read it first: the only thing
 * it may do with our account is open trustlines to the faucet's own test tokens.
 */
export function assertOnlyTrustlines(tx: Transaction, me: string): void {
  // An account can also be written as a muxed "M..." address, which our signature covers too.
  const ours = (address: string) => extractBaseAddress(address) === me;
  if (ours(tx.source)) throw new Error("the faucet wants our account to send the transaction; not signing");
  for (const operation of tx.operations) {
    if (!ours(operation.source ?? tx.source)) continue;
    const trustline =
      operation.type === "changeTrust" &&
      operation.line instanceof Asset &&
      operation.line.getIssuer() === USDC_ISSUER &&
      (operation.limit === undefined || Number(operation.limit) > 0);
    if (!trustline) throw new Error(`the faucet asks for more than a trustline (${operation.type}); not signing`);
  }
}

/**
 * The faucet leaves out any token the account already has a trustline for. Such an account
 * gets a transaction with no USDC in it, or with nothing at all, which is not worth signing.
 */
export function paysUsdc(tx: Transaction, me: string): boolean {
  return tx.operations.some(
    (operation) =>
      operation.type === "payment" &&
      operation.destination === me &&
      operation.asset.getCode() === "USDC" &&
      operation.asset.getIssuer() === USDC_ISSUER,
  );
}
