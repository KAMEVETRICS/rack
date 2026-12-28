// What an account needs before it can trade here: XLM, and a way to hold test USDC.
import { Asset, Keypair, type Transaction, rpc, xdr } from "@stellar/stellar-sdk";
import { USDC_ISSUER } from "./network.ts";

export const usdcAsset = () => new Asset("USDC", USDC_ISSUER);

/** Gives the account test XLM from friendbot if it does not exist yet. */
export async function ensureFunded(server: rpc.Server, publicKey: string): Promise<void> {
  try {
    await server.getAccount(publicKey);
  } catch {
    await server.fundAddress(publicKey);
  }
}

/** The account's test USDC in stroops, or undefined when it has no USDC trustline yet. */
export async function usdcBalance(
  server: Pick<rpc.Server, "getLedgerEntries">,
  publicKey: string,
): Promise<bigint | undefined> {
  const key = xdr.LedgerKey.trustline(
    new xdr.LedgerKeyTrustLine({
      accountId: Keypair.fromPublicKey(publicKey).xdrAccountId(),
      asset: usdcAsset().toTrustLineXdrObject(),
    }),
  );
  const { entries } = await server.getLedgerEntries(key);
  const entry = entries[0]?.val;
  if (!entry) return undefined;
  if (entry.type !== "trustline") throw new Error(`unexpected ledger entry for USDC balance: ${entry.type}`);
  return BigInt(entry.value.balance.toString());
}

/** Sends a signed transaction and waits for it to succeed. Returns its hash. */
export async function sendAndWait(server: rpc.Server, tx: Transaction): Promise<string> {
  const sent = await server.sendTransaction(tx);
  if (sent.status !== "PENDING") throw new Error(`transaction was not accepted: ${sent.status}`);
  const done = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (done.status !== "SUCCESS") throw new Error(`transaction ${sent.hash} ended as ${done.status}`);
  return sent.hash;
}
