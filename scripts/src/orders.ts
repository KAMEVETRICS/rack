// The contract as the scripts use it: signed with a local testnet key.
import { Keypair, contract } from "@stellar/stellar-sdk";
import { connectContract } from "../../common/contract.ts";
import { NETWORK_PASSPHRASE } from "../../common/network.ts";
import { readDeployment } from "./config.ts";

export { CANCELLED, FILLED, OPEN, type Order } from "../../common/contract.ts";

/** Connects to the deployed contract. Without a key only the reads work. */
export function connect(keypair?: Keypair, contractId = readDeployment().contractId) {
  return connectContract(
    contractId,
    keypair && {
      publicKey: keypair.publicKey(),
      signTransaction: contract.basicNodeSigner(keypair, NETWORK_PASSPHRASE).signTransaction,
    },
  );
}
