import { test } from "node:test";
import assert from "node:assert/strict";
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder, type xdr } from "@stellar/stellar-sdk";
import { USDC_ISSUER } from "../src/config.ts";
import { assertOnlyTrustlines } from "../src/faucet.ts";

const faucet = Keypair.random().publicKey();
const me = Keypair.random().publicKey();
const usdc = new Asset("USDC", USDC_ISSUER);
const trust = Operation.changeTrust({ asset: usdc, source: me });
const gift = Operation.payment({ destination: me, asset: usdc, amount: "1000" });

function transaction(source: string, ...operations: xdr.Operation[]) {
  const builder = new TransactionBuilder(new Account(source, "1"), { fee: "100", networkPassphrase: Networks.TESTNET });
  for (const operation of operations) builder.addOperation(operation);
  return builder.setTimeout(30).build();
}

test("a faucet transaction that only asks for a trustline is accepted", () => {
  assert.doesNotThrow(() => assertOnlyTrustlines(transaction(faucet, trust, gift), me));
});

test("a faucet transaction that asks for anything else is refused", () => {
  const payOut = Operation.payment({ destination: faucet, asset: Asset.native(), amount: "1", source: me });
  const otherAsset = Operation.changeTrust({ asset: new Asset("USDC", faucet), source: me });
  for (const bad of [
    transaction(faucet, trust, payOut),
    transaction(faucet, otherAsset),
    transaction(me, gift),
  ]) {
    assert.throws(() => assertOnlyTrustlines(bad, me), /not signing/);
  }
});
