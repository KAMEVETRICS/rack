import { test } from "node:test";
import assert from "node:assert/strict";
import { Account, Asset, Keypair, MuxedAccount, Networks, Operation, TransactionBuilder, type xdr } from "@stellar/stellar-sdk";
import { assertOnlyTrustlines, paysUsdc } from "./faucet.ts";
import { USDC_ISSUER } from "./network.ts";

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
  const removeTrust = Operation.changeTrust({ asset: usdc, limit: "0", source: me });
  for (const bad of [
    transaction(faucet, trust, payOut),
    transaction(faucet, otherAsset),
    transaction(faucet, removeTrust),
    transaction(me, gift),
  ]) {
    assert.throws(() => assertOnlyTrustlines(bad, me), /not signing/);
  }
});

test("our account written as a muxed address is still our account", () => {
  const muxed = new MuxedAccount(new Account(me, "1"), "7");
  const payOut = Operation.payment({ destination: faucet, asset: Asset.native(), amount: "1", source: muxed.accountId() });
  const sentByUs = new TransactionBuilder(muxed, { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(gift)
    .setTimeout(30)
    .build();
  // Read it back from XDR, as the page and the script do.
  const read = (tx: ReturnType<typeof transaction>) =>
    TransactionBuilder.fromXDR(tx.toXDR(), Networks.TESTNET) as ReturnType<typeof transaction>;
  assert.throws(() => assertOnlyTrustlines(read(transaction(faucet, trust, payOut)), me), /not signing/);
  assert.throws(() => assertOnlyTrustlines(read(sentByUs), me), /not signing/);
});

// The faucet leaves out any token the account already has a trustline for.
test("only a faucet transaction that pays us test USDC is worth signing", () => {
  assert.equal(paysUsdc(transaction(faucet, trust, gift), me), true);
  const blnd = new Asset("BLND", USDC_ISSUER);
  const onlyOtherTokens = transaction(
    faucet,
    Operation.changeTrust({ asset: blnd, source: me }),
    Operation.payment({ destination: me, asset: blnd, amount: "1000" }),
  );
  const paysSomeoneElse = transaction(faucet, Operation.payment({ destination: faucet, asset: usdc, amount: "1000" }));
  const nothingInIt = transaction(faucet);
  for (const useless of [onlyOtherTokens, paysSomeoneElse, nothingInIt]) {
    assert.equal(paysUsdc(useless, me), false);
  }
});
