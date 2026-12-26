import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchXlmPrice } from "./price.ts";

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
