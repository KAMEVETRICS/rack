import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair, Networks, rpc } from "@stellar/stellar-sdk";

// Testnet only.
export const RPC_URL = "https://soroban-testnet.stellar.org";
export const NETWORK_PASSPHRASE = Networks.TESTNET;
export const BLEND_POOL = "CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF";
export const USDC = "CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU";
export const USDC_ISSUER = "GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56";
export const XLM = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
export const FAUCET_URL = "https://ewqw4hx7oa.execute-api.us-east-1.amazonaws.com/getAssets";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const DEPLOYMENT_FILE = path.join(ROOT, "deployments/testnet.json");
export const WASM_FILE = path.join(ROOT, "target/wasm32v1-none/release/limit_order.wasm");

export type Deployment = {
  network: "testnet";
  contractId: string;
  wasmHash: string;
  pool: string;
  usdc: string;
  xlm: string;
  deployer: string;
  uploadTx: string;
  createTx: string;
};

export function readDeployment(): Deployment {
  return JSON.parse(readFileSync(DEPLOYMENT_FILE, "utf8")) as Deployment;
}

/**
 * A testnet key kept in a git-ignored file, so that every run uses the same account.
 * The file is readable only by its owner.
 */
export function loadOrCreateKeypair(name: string, dir = path.join(ROOT, ".secrets")): Keypair {
  const file = path.join(dir, `${name}.secret`);
  try {
    return Keypair.fromSecret(readFileSync(file, "utf8").trim());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const keypair = Keypair.random();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(file, `${keypair.secret()}\n`, { mode: 0o600, flag: "wx" });
  return keypair;
}

/** Gives the account test XLM from friendbot if it does not exist yet. */
export async function ensureFunded(server: rpc.Server, publicKey: string): Promise<void> {
  try {
    await server.getAccount(publicKey);
  } catch {
    await server.fundAddress(publicKey);
  }
}
