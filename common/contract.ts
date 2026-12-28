// The limit-order contract, as TypeScript calls. The scripts and the web page both use this.
import { contract, rpc } from "@stellar/stellar-sdk";
import { type LedgerOrder, readContractMeta, readOrdersBatch } from "./ledger.ts";
import { NETWORK_PASSPHRASE, RPC_URL } from "./network.ts";

export const OPEN = 0;
export const FILLED = 1;
export const CANCELLED = 2;

export type Order = LedgerOrder;

type Call<T> = Promise<contract.AssembledTransaction<T>>;
type Methods = {
  place(args: { owner: string; usdc_amount: bigint; xlm_amount: bigint }): Call<contract.Result<number>>;
  fill(args: { id: number; filler: string }): Call<contract.Result<void>>;
  cancel(args: { id: number }): Call<contract.Result<void>>;
  order(args: { id: number }): Call<contract.Result<Order>>;
  value(args: { id: number }): Call<contract.Result<bigint>>;
  claimable_interest(args: { owner: string }): Call<bigint>;
  claim_interest(args: { owner: string }): Call<bigint>;
  count(): Call<number>;
};

/** Who signs, and how. Leave it out to only read. */
export type Signer = { publicKey: string; signTransaction: contract.ClientOptions["signTransaction"] };

/** Signs and sends a call, and gives back its result and transaction hash. */
async function send<T>(call: contract.AssembledTransaction<contract.Result<T>>) {
  // A refusal by the contract shows up while the call is simulated, before anything is signed.
  if (call.result.isErr()) throw new Error(`refused: ${call.result.unwrapErr().message}`);
  const sent = await call.signAndSend();
  return { result: sent.result.unwrap(), tx: sent.sendTransactionResponse!.hash };
}

export async function connectContract(contractId: string, signer?: Signer) {
  const server = new rpc.Server(RPC_URL);
  const client = await contract.Client.from<Methods>({
    contractId,
    rpcUrl: RPC_URL,
    networkPassphrase: NETWORK_PASSPHRASE,
    ...signer,
  });
  const me = () => {
    if (!signer) throw new Error("this call needs a signer");
    return signer.publicKey;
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
    async getOrders(ids: number[]) {
      return readOrdersBatch(server, contractId, ids);
    },
    async value(id: number) {
      return (await client.value({ id })).result.unwrap();
    },
    async claimableInterest(owner: string) {
      return (await client.claimable_interest({ owner })).result;
    },
    async claimInterest() {
      const call = await client.claim_interest({ owner: me() });
      const sent = await call.signAndSend();
      return { amount: sent.result, tx: sent.sendTransactionResponse!.hash };
    },
    async count() {
      return (await readContractMeta(server, contractId)).count;
    },
  };
}
