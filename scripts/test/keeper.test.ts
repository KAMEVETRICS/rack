import { test } from "node:test";
import assert from "node:assert/strict";
import { type Book, runPass, shouldFill, shouldFillOrder } from "../src/keeper.ts";

test("a market price under the limit fills", () => {
  assert.equal(shouldFill(0.2, 0.19), true);
});

test("a price at the limit, or no real price, does not fill", () => {
  for (const market of [0.2, 0, -0.1, Number.NaN, Number.POSITIVE_INFINITY, undefined]) {
    assert.equal(shouldFill(0.2, market), false, `market ${market}`);
  }
});

/** Orders as [USDC, XLM, status], with ids from 1. `lost` ids fail to fill, as when another bot got there first. */
function fakeBook(orders: [number, number, number][], lost: number[] = []): Book {
  return {
    count: async () => orders.length,
    getOrder: async (id) => {
      const [usdc, xlm, status] = orders[id - 1]!;
      return { owner: "G", usdc_amount: BigInt(usdc), xlm_amount: BigInt(xlm), shares: 0n, status };
    },
    fill: async (id) => {
      if (lost.includes(id)) throw new Error("Error(Contract, #3)");
      return `tx${id}`;
    },
  };
}

test("only open orders whose price is reached are filled", async () => {
  // 1 is closed, 2 asks 0.15 per XLM (not reached at 0.19), 3 asks 0.20.
  const book = fakeBook([[20, 100, 1], [15, 100, 0], [20, 100, 0]]);
  assert.deepEqual(await runPass(book, 0.19, { log: () => {} }), [{ id: 3, tx: "tx3" }]);
});

test("a lost race does not stop the bot", async () => {
  const lines: string[] = [];
  const book = fakeBook([[20, 100, 0], [20, 100, 0]], [1]);
  const filled = await runPass(book, 0.19, { log: (line) => lines.push(line) });
  assert.deepEqual(filled, [{ id: 2, tx: "tx2" }]);
  assert.ok(lines.some((line) => line.includes("order 1")), lines.join("\n"));
});

test("without a usable price nothing is filled", async () => {
  assert.deepEqual(await runPass(fakeBook([[20, 100, 0]]), Number.NaN, { log: () => {} }), []);
});

test("a bot told which orders to watch leaves the others alone", async () => {
  const book = fakeBook([[20, 100, 0], [20, 100, 0]]);
  assert.deepEqual(await runPass(book, 0.19, { ids: [2], log: () => {} }), [{ id: 2, tx: "tx2" }]);
});

test("a pass with nothing to fill says whether any open orders were checked", async () => {
  const closedLines: string[] = [];
  await runPass(fakeBook([[20, 100, 1]]), 0.19, { log: (line) => closedLines.push(line) });
  assert.deepEqual(closedLines, ["no open orders"]);

  const waitingLines: string[] = [];
  await runPass(fakeBook([[15, 100, 0], [10, 100, 0]]), 0.19, { log: (line) => waitingLines.push(line) });
  assert.deepEqual(waitingLines, ["no open orders in reach (checked 2)"]);
});

test("BigInt order check avoids float precision loss and respects maxXlm and closedIds cache", async () => {
  // Huge i128-scale values beyond Number.MAX_SAFE_INTEGER still compare accurately.
  assert.equal(shouldFillOrder(20_000_000_000_000_000_000n, 100_000_000_000_000_000_000n, 0.19), true);
  assert.equal(shouldFillOrder(20_000_000_000_000_000_000n, 100_000_000_000_000_000_000n, 0.2), false);

  let reads = 0;
  const base = fakeBook([[20, 100, 1], [20, 100, 0], [20, 100, 0]]);
  const book: Book = {
    ...base,
    getOrder: async (id) => {
      reads++;
      return base.getOrder(id);
    },
  };
  const closedIds = new Set<number>();
  const lines: string[] = [];
  // Cap at 150 stroops of XLM: fills order 2 (100), skips order 3 (would push spend to 200).
  const filled = await runPass(book, 0.19, { closedIds, maxXlm: 150n, log: (l) => lines.push(l) });
  assert.deepEqual(filled, [{ id: 2, tx: "tx2" }]);
  assert.ok(closedIds.has(1) && closedIds.has(2) && !closedIds.has(3));
  assert.ok(lines.some((l) => l.includes("max-xlm")));

  // Second pass only reads order 3 (orders 1 and 2 were cached as closed).
  reads = 0;
  await runPass(book, 0.19, { closedIds, maxXlm: 150n, log: () => {} });
  assert.equal(reads, 1);
});

test("runPass uses batched getOrders when available and handles missing entries", async () => {
  const batchCalls: number[][] = [];
  const orders = new Map<number, [number, number, number]>([
    [1, [20, 100, 1]],
    [2, [20, 100, 0]],
    // id 3 omitted to simulate an archived entry
    [4, [15, 100, 0]],
  ]);
  const book: Book = {
    count: async () => 4,
    getOrder: async () => {
      throw new Error("should not fall back to per-order getOrder when getOrders is available");
    },
    getOrders: async (ids) => {
      batchCalls.push(ids);
      const out = new Map();
      for (const id of ids) {
        const row = orders.get(id);
        if (row) {
          out.set(id, { owner: "G", usdc_amount: BigInt(row[0]), xlm_amount: BigInt(row[1]), shares: 0n, status: row[2] });
        }
      }
      return out;
    },
    fill: async (id) => `tx${id}`,
  };

  const closedIds = new Set<number>();
  const lines: string[] = [];
  const filled = await runPass(book, 0.19, { closedIds, log: (l) => lines.push(l) });
  assert.deepEqual(filled, [{ id: 2, tx: "tx2" }]);
  assert.deepEqual(batchCalls, [[1, 2, 3, 4]]);
  assert.ok(lines.some((l) => l.includes("order 3") && l.includes("missing")));
  assert.ok(closedIds.has(1) && closedIds.has(2) && !closedIds.has(4));

  // Next pass skips closed orders 1 and 2 in the batch request.
  await runPass(book, 0.19, { closedIds, log: () => {} });
  assert.deepEqual(batchCalls[1], [3, 4]);
});
