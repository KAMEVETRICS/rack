import { test } from "node:test";
import assert from "node:assert/strict";
import { Address, Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import {
  MAX_LEDGER_KEYS,
  type LedgerOrder,
  type LedgerReader,
  type RateReader,
  orderValueFromRate,
  readBlendSupplyRate,
  readContractMeta,
  readOrdersBatch,
} from "./ledger.ts";
import { BLEND_POOL, USDC, XLM } from "./network.ts";

const CONTRACT_ID = "CATIHBP2XPPQPXT4NSG2NBD22SASHINBMUNLMB7EZGV5NX6LVA4XVV5G";
const OWNER = Keypair.random().publicKey();

function makeInstanceEntry(items: [string, xdr.ScVal][]) {
  const storage = items.map(
    ([variant, val]) =>
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(variant)]),
        val,
      }),
  );
  const instance = new xdr.ScContractInstance({
    executable: xdr.ContractExecutable.contractExecutableStellarAsset(),
    storage,
  });
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: xdr.ExtensionPoint.v0(),
      contract: new Address(CONTRACT_ID).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
      val: xdr.ScVal.scvContractInstance(instance),
    }),
  );
}

function makeOrderEntry(id: number, order: LedgerOrder) {
  const val = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("owner"), val: new Address(order.owner).toScVal() }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("shares"), val: nativeToScVal(order.shares, { type: "i128" }) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("status"), val: xdr.ScVal.scvU32(order.status) }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("usdc_amount"),
      val: nativeToScVal(order.usdc_amount, { type: "i128" }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("xlm_amount"),
      val: nativeToScVal(order.xlm_amount, { type: "i128" }),
    }),
  ]);
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: xdr.ExtensionPoint.v0(),
      contract: new Address(CONTRACT_ID).toScAddress(),
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Order"), xdr.ScVal.scvU32(id)]),
      durability: xdr.ContractDataDurability.persistent,
      val,
    }),
  );
}

test("readContractMeta decodes Count, Pool, Usdc, and Xlm from instance storage", async () => {
  const entry = makeInstanceEntry([
    ["Count", xdr.ScVal.scvU32(14)],
    ["Pool", new Address(BLEND_POOL).toScVal()],
    ["Usdc", new Address(USDC).toScVal()],
    ["Xlm", new Address(XLM).toScVal()],
  ]);
  const server = {
    getLedgerEntries: async () => ({ latestLedger: 1, entries: [{ val: entry }] }),
  } as unknown as LedgerReader;

  const meta = await readContractMeta(server, CONTRACT_ID);
  assert.deepEqual(meta, { count: 14, pool: BLEND_POOL, usdc: USDC, xlm: XLM });
});

test("readContractMeta defaults count to 0 before first order and throws when missing", async () => {
  const emptyInstance = makeInstanceEntry([["Pool", new Address(BLEND_POOL).toScVal()]]);
  const freshServer = {
    getLedgerEntries: async () => ({ latestLedger: 1, entries: [{ val: emptyInstance }] }),
  } as unknown as LedgerReader;
  assert.equal((await readContractMeta(freshServer, CONTRACT_ID)).count, 0);

  const missingServer = {
    getLedgerEntries: async () => ({ latestLedger: 1, entries: [] }),
  } as unknown as LedgerReader;
  await assert.rejects(() => readContractMeta(missingServer, CONTRACT_ID), /not found/);
});

test("readOrdersBatch chunks over 200 keys, maps out-of-order entries by id, and skips missing ones", async () => {
  const callSizes: number[] = [];
  const server = {
    getLedgerEntries: async (...keys: xdr.LedgerKey[]) => {
      callSizes.push(keys.length);
      const entries: { val: xdr.LedgerEntryData }[] = [];
      // Return entries in reverse order and drop id 250 to simulate an archived entry.
      for (const k of [...keys].reverse()) {
        const cd = k.value as xdr.LedgerKeyContractData;
        const vec = cd.key.value as xdr.ScVal[];
        const id = vec[1]!.value as number;
        if (id === 250) continue;
        entries.push({
          val: makeOrderEntry(id, {
            owner: OWNER,
            usdc_amount: BigInt(id) * 10_000_000n,
            xlm_amount: BigInt(id) * 100_000_000n,
            shares: BigInt(id) * 9_000_000n,
            status: id % 2,
          }),
        });
      }
      return { latestLedger: 100, entries };
    },
  } as unknown as LedgerReader;

  // 405 unique ids (plus duplicates and invalid <= 0 ids) should produce 3 RPC calls: 200, 200, 5.
  const ids = [0, -1, 1, 1, ...Array.from({ length: 405 }, (_, i) => i + 1)];
  const map = await readOrdersBatch(server, CONTRACT_ID, ids);

  assert.deepEqual(callSizes.sort((a, b) => b - a), [MAX_LEDGER_KEYS, MAX_LEDGER_KEYS, 5]);
  assert.equal(map.size, 404);
  assert.equal(map.has(250), false);
  assert.deepEqual(map.get(405), {
    owner: OWNER,
    usdc_amount: 4050_000_000n,
    xlm_amount: 40500_000_000n,
    shares: 3645_000_000n,
    status: 1,
  });

  // Empty id list makes zero RPC calls.
  let called = false;
  const noopServer = {
    getLedgerEntries: async () => {
      called = true;
      return { latestLedger: 1, entries: [] };
    },
  } as unknown as LedgerReader;
  assert.equal((await readOrdersBatch(noopServer, CONTRACT_ID, [])).size, 0);
  assert.equal(called, false);
});

test("orderValueFromRate matches contract floor division", () => {
  // 92_064_891 * 1_086_199_685_337 = 100_000_855_666_... -> floor to 100_000_855 stroops
  assert.equal(orderValueFromRate(92_064_891n, 1_086_199_685_337n), 100_000_855n);
  assert.equal(orderValueFromRate(0n, 1_086_199_685_337n), 0n);
  assert.equal(orderValueFromRate(100n, 0n), 0n);
});

test("readBlendSupplyRate reads b_rate from simulated get_reserve and rejects failures", async () => {
  const retval = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("data"),
      val: xdr.ScVal.scvMap([
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol("b_rate"),
          val: nativeToScVal(1_086_199_685_337n, { type: "i128" }),
        }),
      ]),
    }),
  ]);
  const okServer = {
    simulateTransaction: async () => ({
      id: "1",
      latestLedger: 1,
      result: { auth: [], retval },
      transactionData: "",
      minResourceFee: "100",
      events: [],
    }),
  } as unknown as RateReader;

  assert.equal(await readBlendSupplyRate(okServer, BLEND_POOL, USDC), 1_086_199_685_337n);

  const errServer = {
    simulateTransaction: async () => ({ id: "1", latestLedger: 1, error: "pool unreachable" }),
  } as unknown as RateReader;
  await assert.rejects(() => readBlendSupplyRate(errServer, BLEND_POOL, USDC), /pool unreachable/);
});
