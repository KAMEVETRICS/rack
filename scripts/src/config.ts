// Files and keys on the machine that runs the scripts.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";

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
