import { Asset, type Transaction } from "@stellar/stellar-sdk";
import { USDC_ISSUER } from "./network.ts";

/**
 * Blend's faucet builds the transaction and we sign it, so read it first: the only thing
 * it may do with our account is open trustlines to the faucet's own test tokens.
 */
export function assertOnlyTrustlines(tx: Transaction, me: string): void {
  if (tx.source === me) throw new Error("the faucet wants our account to send the transaction; not signing");
  for (const operation of tx.operations) {
    if ((operation.source ?? tx.source) !== me) continue;
    const trustline =
      operation.type === "changeTrust" && operation.line instanceof Asset && operation.line.getIssuer() === USDC_ISSUER;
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
