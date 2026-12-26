// Gets an account ready to hold test USDC, using Blend's public testnet faucet.
import { Asset, BASE_FEE, Keypair, Operation, Transaction, TransactionBuilder, rpc } from "@stellar/stellar-sdk";
import { FAUCET_URL, NETWORK_PASSPHRASE, RPC_URL, USDC_ISSUER, sendAndWait } from "./config.ts";

const usdc = () => new Asset("USDC", USDC_ISSUER);

/**
 * The faucet builds the transaction and we sign it, so read it first: the only thing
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

/** The account's test USDC in stroops, or undefined when it cannot hold USDC yet. */
export async function usdcBalance(server: rpc.Server, publicKey: string): Promise<bigint | undefined> {
  try {
    const { balanceEntry } = await server.getAssetBalance(publicKey, usdc(), NETWORK_PASSPHRASE);
    return balanceEntry && BigInt(balanceEntry.amount);
  } catch {
    return undefined;
  }
}

/** Claims test USDC from the faucet. Returns the transaction hash. */
export async function getTestUsdc(keypair: Keypair, server = new rpc.Server(RPC_URL)): Promise<string> {
  const response = await fetch(`${FAUCET_URL}?userId=${keypair.publicKey()}`);
  const body = (await response.text()).trim();
  if (!response.ok) throw new Error(`the faucet answered ${response.status}: ${body.slice(0, 200)}`);
  const tx = TransactionBuilder.fromXDR(body, NETWORK_PASSPHRASE);
  if (!(tx instanceof Transaction)) throw new Error("the faucet sent an unexpected kind of transaction; not signing");
  assertOnlyTrustlines(tx, keypair.publicKey());
  tx.sign(keypair);
  return sendAndWait(server, tx);
}

/** Lets the account receive test USDC. */
export async function ensureUsdcTrustline(server: rpc.Server, keypair: Keypair): Promise<void> {
  if ((await usdcBalance(server, keypair.publicKey())) !== undefined) return;
  const account = await server.getAccount(keypair.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(Operation.changeTrust({ asset: usdc() }))
    .setTimeout(60)
    .build();
  tx.sign(keypair);
  await sendAndWait(server, tx);
}
