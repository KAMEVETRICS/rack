import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, xdr } from "@stellar/stellar-sdk";
import { usdcAsset, usdcBalance } from "./account.ts";

const account = Keypair.random().publicKey();

function trustlineEntry(balance: bigint) {
  return xdr.LedgerEntryData.trustline(
    new xdr.TrustLineEntry({
      accountId: Keypair.fromPublicKey(account).xdrAccountId(),
      asset: usdcAsset().toTrustLineXdrObject(),
      balance,
      limit: 1_000_000_000_000n,
      flags: 1,
      ext: xdr.TrustLineEntryExt.v0(),
    }),
  );
}

test("usdcBalance reads the trustline balance in stroops", async () => {
  const server = {
    getLedgerEntries: async () => ({ latestLedger: 1, entries: [{ val: trustlineEntry(250_000_000n) }] }),
  } as unknown as Parameters<typeof usdcBalance>[0];
  assert.equal(await usdcBalance(server, account), 250_000_000n);
});

test("usdcBalance returns undefined when the account has no USDC trustline", async () => {
  const server = {
    getLedgerEntries: async () => ({ latestLedger: 1, entries: [] }),
  } as unknown as Parameters<typeof usdcBalance>[0];
  assert.equal(await usdcBalance(server, account), undefined);
});

test("usdcBalance lets RPC failures throw instead of looking like zero balance", async () => {
  const server = {
    getLedgerEntries: async () => {
      throw new Error("RPC unavailable");
    },
  } as unknown as Parameters<typeof usdcBalance>[0];
  await assert.rejects(() => usdcBalance(server, account), /RPC unavailable/);
});
