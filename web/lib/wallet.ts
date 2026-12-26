// The Varial browser wallet (called Freighter until October 2026).
import { getNetwork, isConnected, requestAccess, signTransaction } from "@stellar/varial-sdk";
import { NETWORK_PASSPHRASE } from "../../common/network.ts";
import { Problem } from "./view.ts";

/** Asks the wallet for the account to use, on testnet only. */
export async function connectWallet(): Promise<string> {
  if (!(await isConnected()).isConnected) {
    throw new Problem("Varial (formerly Freighter) is not installed. Get it from varialwallet.com, then reload this page.");
  }
  const { address, error } = await requestAccess();
  if (error) throw new Error(error.message);
  if ((await getNetwork()).networkPassphrase !== NETWORK_PASSPHRASE) {
    throw new Problem("Your wallet is on another network. Switch it to Test Net, then connect again.");
  }
  return address;
}

export const signWith = (address: string) => (xdr: string) =>
  signTransaction(xdr, { networkPassphrase: NETWORK_PASSPHRASE, address });
