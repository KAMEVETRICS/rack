import { test } from "node:test";
import assert from "node:assert/strict";
import { type Book, fetchXlmPrice, runPass, shouldFill } from "../src/keeper.ts";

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

const reply = (body: unknown, ok = true) => async () =>
  ({ ok, status: ok ? 200 : 500, json: async () => body }) as Response;

test("the price feed's answer is read", async () => {
  assert.equal(await fetchXlmPrice(reply({ stellar: { usd: 0.19 } })), 0.19);
});

test("a failed or nonsense price feed gives no price", async () => {
  const offline = async (): Promise<Response> => {
    throw new Error("offline");
  };
  for (const feed of [reply({}, false), reply({ stellar: { usd: "0.19" } }), reply({ stellar: { usd: -1 } }), reply(null), offline]) {
    assert.ok(Number.isNaN(await fetchXlmPrice(feed)));
  }
});
