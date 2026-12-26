// What an account needs before it can trade here: XLM, and a way to hold test USDC.
import { Asset, type Transaction, rpc } from "@stellar/stellar-sdk";
import { NETWORK_PASSPHRASE, USDC_ISSUER } from "./network.ts";

export const usdcAsset = () => new Asset("USDC", USDC_ISSUER);

/** Gives the account test XLM from friendbot if it does not exist yet. */
export async function ensureFunded(server: rpc.Server, publicKey: string): Promise<void> {
  try {
    await server.getAccount(publicKey);
  } catch {
    await server.fundAddress(publicKey);
  }
}

/** The account's test USDC in stroops, or undefined when it cannot hold USDC yet. */
export async function usdcBalance(server: rpc.Server, publicKey: string): Promise<bigint | undefined> {
  try {
    const { balanceEntry } = await server.getAssetBalance(publicKey, usdcAsset(), NETWORK_PASSPHRASE);
    return balanceEntry && BigInt(balanceEntry.amount);
  } catch {
    return undefined;
  }
}

/** Sends a signed transaction and waits for it to succeed. Returns its hash. */
export async function sendAndWait(server: rpc.Server, tx: Transaction): Promise<string> {
  const sent = await server.sendTransaction(tx);
  if (sent.status !== "PENDING") throw new Error(`transaction was not accepted: ${sent.status}`);
  const done = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (done.status !== "SUCCESS") throw new Error(`transaction ${sent.hash} ended as ${done.status}`);
  return sent.hash;
}
