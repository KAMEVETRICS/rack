import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchStellarDexPrice, fetchXlmPrice, verifiedPrice } from "./price.ts";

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

test("Stellar DEX price feed and dual-source divergence guard work cleanly", async () => {
  assert.equal(await fetchStellarDexPrice(reply({ _embedded: { records: [{ close: "0.1145" }] } })), 0.1145);
  assert.ok(Number.isNaN(await fetchStellarDexPrice(reply({}, false))));

  // Agrees within 5% -> passes
  assert.equal(verifiedPrice(0.114, 0.115), 0.114);
  // Diverges by >5% (glitch or depeg) -> refuses to fill
  assert.ok(Number.isNaN(verifiedPrice(0.09, 0.115)));
  // Secondary unavailable -> falls back to primary
  assert.equal(verifiedPrice(0.114, Number.NaN), 0.114);
  // Primary unavailable -> refuses
  assert.ok(Number.isNaN(verifiedPrice(Number.NaN, 0.115)));
});
