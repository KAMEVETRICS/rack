import { test } from "node:test";
import assert from "node:assert/strict";
import { Address, Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { CANCELLED, FILLED, OPEN, type Order } from "../../common/contract.ts";
import { BLEND_POOL, USDC } from "../../common/network.ts";
import { type OrderRow, readOrdersFromLedger } from "../lib/orders.ts";

const CONTRACT_ID = "CATIHBP2XPPQPXT4NSG2NBD22SASHINBMUNLMB7EZGV5NX6LVA4XVV5G";
const OWNER = Keypair.random().publicKey();

function instanceEntry(count: number) {
  const instance = new xdr.ScContractInstance({
    executable: xdr.ContractExecutable.contractExecutableStellarAsset(),
    storage: [
      new xdr.ScMapEntry({ key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Count")]), val: xdr.ScVal.scvU32(count) }),
      new xdr.ScMapEntry({ key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Pool")]), val: new Address(BLEND_POOL).toScVal() }),
      new xdr.ScMapEntry({ key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Usdc")]), val: new Address(USDC).toScVal() }),
    ],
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

function orderEntry(id: number, order: Order) {
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: xdr.ExtensionPoint.v0(),
      contract: new Address(CONTRACT_ID).toScAddress(),
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Order"), xdr.ScVal.scvU32(id)]),
      durability: xdr.ContractDataDurability.persistent,
      val: xdr.ScVal.scvMap([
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
      ]),
    }),
  );
}

function fakeServer(orders: Map<number, Order>, bRate: bigint) {
  let ledgerCalls = 0;
  let simCalls = 0;
  const requestedOrderIds: number[][] = [];
  const server = {
    getLedgerEntries: async (...keys: xdr.LedgerKey[]) => {
      ledgerCalls++;
      const entries: { val: xdr.LedgerEntryData }[] = [];
      const batchIds: number[] = [];
      for (const k of keys) {
        const cd = k.value as xdr.LedgerKeyContractData;
        if (cd.key.type === "scvLedgerKeyContractInstance") {
          entries.push({ val: instanceEntry(orders.size) });
        } else {
          const id = (cd.key.value as xdr.ScVal[])[1]!.value as number;
          batchIds.push(id);
          const o = orders.get(id);
          if (o) entries.push({ val: orderEntry(id, o) });
        }
      }
      if (batchIds.length > 0) requestedOrderIds.push(batchIds);
      return { latestLedger: 1, entries };
    },
    simulateTransaction: async () => {
      simCalls++;
      return {
        id: "1",
        latestLedger: 1,
        result: {
          auth: [],
          retval: xdr.ScVal.scvMap([
            new xdr.ScMapEntry({
              key: xdr.ScVal.scvSymbol("data"),
              val: xdr.ScVal.scvMap([
                new xdr.ScMapEntry({
                  key: xdr.ScVal.scvSymbol("b_rate"),
                  val: nativeToScVal(bRate, { type: "i128" }),
                }),
              ]),
            }),
          ]),
        },
        transactionData: "",
        minResourceFee: "100",
        events: [],
      };
    },
  };
  return {
    server: server as unknown as Parameters<typeof readOrdersFromLedger>[0],
    stats: () => ({ ledgerCalls, simCalls, requestedOrderIds }),
  };
}

test("readOrdersFromLedger batches reads, fetches Blend rate once for open orders, and caches closed ones", async () => {
  const orders = new Map<number, Order>([
    [1, { owner: OWNER, usdc_amount: 100_000_000n, xlm_amount: 1_000_000_000n, shares: 90_000_000n, status: FILLED }],
    [2, { owner: OWNER, usdc_amount: 50_000_000n, xlm_amount: 500_000_000n, shares: 50_000_000n, status: OPEN }],
    [3, { owner: OWNER, usdc_amount: 200_000_000n, xlm_amount: 2_000_000_000n, shares: 200_000_000n, status: OPEN }],
  ]);
  const mock = fakeServer(orders, 1_100_000_000_000n); // b_rate = 1.1
  const cache = new Map<number, OrderRow>();

  // First load: 1 instance call + 1 batch order call + 1 Blend rate call for both open orders.
  const first = await readOrdersFromLedger(mock.server, CONTRACT_ID, { cache });
  assert.deepEqual(first.map((r) => r.id), [3, 2, 1]);
  assert.equal(first[0]!.value, 220_000_000n);
  assert.equal(first[1]!.value, 55_000_000n);
  assert.equal(first[2]!.value, 0n);
  assert.equal(mock.stats().ledgerCalls, 2);
  assert.equal(mock.stats().simCalls, 1);
  assert.deepEqual(mock.stats().requestedOrderIds, [[3, 2, 1]]);
  assert.ok(cache.has(1) && !cache.has(2) && !cache.has(3));

  // Second load: closed order 1 is served from cache; only open orders 3 and 2 are fetched.
  orders.set(2, { ...orders.get(2)!, status: CANCELLED });
  orders.set(3, { ...orders.get(3)!, status: FILLED });
  const second = await readOrdersFromLedger(mock.server, CONTRACT_ID, { cache });
  assert.deepEqual(second.map((r) => r.value), [0n, 0n, 0n]);
  assert.deepEqual(mock.stats().requestedOrderIds[1], [3, 2]);
  // Zero open orders left -> no Blend simulateTransaction call on the second pass.
  assert.equal(mock.stats().simCalls, 1);

  // Third load: all 3 are cached -> only 1 instance count check, zero batch calls, zero simulations.
  await readOrdersFromLedger(mock.server, CONTRACT_ID, { cache });
  assert.equal(mock.stats().requestedOrderIds.length, 2);
  assert.equal(mock.stats().simCalls, 1);
});
