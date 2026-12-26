// Puts the contract on testnet and records where it is in deployments/testnet.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BASE_FEE, Keypair, Operation, TransactionBuilder, contract, hash, rpc } from "@stellar/stellar-sdk";
import {
  BLEND_POOL, DEPLOYMENT_FILE, NETWORK_PASSPHRASE, RPC_URL, USDC, WASM_FILE, XLM,
  type Deployment, ensureFunded, loadOrCreateKeypair,
} from "./config.ts";

async function uploadWasm(server: rpc.Server, source: Keypair, wasm: Buffer): Promise<string> {
  const account = await server.getAccount(source.publicKey());
  const built = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(Operation.uploadContractWasm({ wasm }))
    .setTimeout(60)
    .build();
  const tx = await server.prepareTransaction(built);
  tx.sign(source);
  const sent = await server.sendTransaction(tx);
  if (sent.status !== "PENDING") throw new Error(`upload was not accepted: ${sent.status}`);
  const done = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (done.status !== "SUCCESS") throw new Error(`upload ${sent.hash} ended as ${done.status}`);
  return sent.hash;
}

if (!existsSync(WASM_FILE)) {
  throw new Error("Build the contract first: cargo build --release --target wasm32v1-none");
}
const wasm = readFileSync(WASM_FILE);
const wasmHash = Buffer.from(hash(wasm)).toString("hex");

const server = new rpc.Server(RPC_URL);
const deployer = loadOrCreateKeypair("deployer");
await ensureFunded(server, deployer.publicKey());

const uploadTx = await uploadWasm(server, deployer, wasm);
console.log(`uploaded WASM ${wasmHash}`);

const create = await contract.Client.deploy(
  { pool: BLEND_POOL, usdc: USDC, xlm: XLM },
  {
    wasmHash,
    rpcUrl: RPC_URL,
    networkPassphrase: NETWORK_PASSPHRASE,
    publicKey: deployer.publicKey(),
    ...contract.basicNodeSigner(deployer, NETWORK_PASSPHRASE),
  },
);
const created = await create.signAndSend();
const client = created.result as contract.Client & { count(): Promise<contract.AssembledTransaction<number>> };
const createTx = created.sendTransactionResponse!.hash;
const contractId = client.options.contractId;

const count = (await client.count()).result;
if (count !== 0) throw new Error(`a new contract should hold no orders, but count() is ${count}`);

const deployment: Deployment = {
  network: "testnet", contractId, wasmHash, pool: BLEND_POOL, usdc: USDC, xlm: XLM,
  deployer: deployer.publicKey(), uploadTx, createTx,
};
mkdirSync(path.dirname(DEPLOYMENT_FILE), { recursive: true });
writeFileSync(DEPLOYMENT_FILE, `${JSON.stringify(deployment, null, 2)}\n`);
console.log(`deployed ${contractId}\ncount() = ${count}\nwrote ${DEPLOYMENT_FILE}`);
