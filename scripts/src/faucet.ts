// Gets an account ready to hold test USDC, using Blend's public testnet faucet.
import { BASE_FEE, Keypair, Operation, Transaction, TransactionBuilder, rpc } from "@stellar/stellar-sdk";
import { sendAndWait, usdcAsset, usdcBalance } from "../../common/account.ts";
import { assertOnlyTrustlines, paysUsdc } from "../../common/faucet.ts";
import { FAUCET_URL, NETWORK_PASSPHRASE, RPC_URL } from "../../common/network.ts";

/** Claims test USDC from the faucet. Returns the transaction hash. */
export async function getTestUsdc(keypair: Keypair, server = new rpc.Server(RPC_URL)): Promise<string> {
  const response = await fetch(`${FAUCET_URL}?userId=${keypair.publicKey()}`);
  const body = (await response.text()).trim();
  if (!response.ok) throw new Error(`the faucet answered ${response.status}: ${body.slice(0, 200)}`);
  const tx = TransactionBuilder.fromXDR(body, NETWORK_PASSPHRASE);
  if (!(tx instanceof Transaction)) throw new Error("the faucet sent an unexpected kind of transaction; not signing");
  assertOnlyTrustlines(tx, keypair.publicKey());
  if (!paysUsdc(tx, keypair.publicKey())) {
    throw new Error("the faucet gives no USDC to an account that already has a USDC trustline; use a new account");
  }
  tx.sign(keypair);
  return sendAndWait(server, tx);
}

/** Lets the account receive test USDC. */
export async function ensureUsdcTrustline(server: rpc.Server, keypair: Keypair): Promise<void> {
  if ((await usdcBalance(server, keypair.publicKey())) !== undefined) return;
  const account = await server.getAccount(keypair.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(Operation.changeTrust({ asset: usdcAsset() }))
    .setTimeout(60)
    .build();
  tx.sign(keypair);
  await sendAndWait(server, tx);
}
