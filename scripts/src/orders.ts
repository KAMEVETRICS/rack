// The limit-order contract, as TypeScript calls.
import { Keypair, contract } from "@stellar/stellar-sdk";
import { NETWORK_PASSPHRASE, RPC_URL, readDeployment } from "./config.ts";

export const OPEN = 0;
export const FILLED = 1;
export const CANCELLED = 2;

export type Order = { owner: string; usdc_amount: bigint; xlm_amount: bigint; shares: bigint; status: number };

type Call<T> = Promise<contract.AssembledTransaction<T>>;
type Methods = {
  place(args: { owner: string; usdc_amount: bigint; xlm_amount: bigint }): Call<contract.Result<number>>;
  fill(args: { id: number; filler: string }): Call<contract.Result<void>>;
  cancel(args: { id: number }): Call<contract.Result<void>>;
  order(args: { id: number }): Call<contract.Result<Order>>;
  value(args: { id: number }): Call<contract.Result<bigint>>;
  count(): Call<number>;
};

/** Signs and sends a call, and gives back its result and transaction hash. */
async function send<T>(call: contract.AssembledTransaction<contract.Result<T>>) {
  // A refusal by the contract shows up while the call is simulated, before anything is signed.
  if (call.result.isErr()) throw new Error(`refused: ${call.result.unwrapErr().message}`);
  const sent = await call.signAndSend();
  return { result: sent.result.unwrap(), tx: sent.sendTransactionResponse!.hash };
}

/** Connects to the deployed contract. Without a signer only the reads work. */
export async function connect(signer?: Keypair, contractId = readDeployment().contractId) {
  const client = await contract.Client.from<Methods>({
    contractId,
    rpcUrl: RPC_URL,
    networkPassphrase: NETWORK_PASSPHRASE,
    ...(signer && { publicKey: signer.publicKey(), ...contract.basicNodeSigner(signer, NETWORK_PASSPHRASE) }),
  });
  const me = () => {
    if (!signer) throw new Error("this call needs a signer");
    return signer.publicKey();
  };
  return {
    async place(usdcAmount: bigint, xlmAmount: bigint) {
      const { result, tx } = await send(await client.place({ owner: me(), usdc_amount: usdcAmount, xlm_amount: xlmAmount }));
      return { id: result, tx };
    },
    async fill(id: number) {
      return (await send(await client.fill({ id, filler: me() }))).tx;
    },
    async cancel(id: number) {
      return (await send(await client.cancel({ id }))).tx;
    },
    async getOrder(id: number) {
      return (await client.order({ id })).result.unwrap();
    },
    async value(id: number) {
      return (await client.value({ id })).result.unwrap();
    },
    async count() {
      return (await client.count()).result;
    },
  };
}
