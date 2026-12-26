import { test } from "node:test";
import assert from "node:assert/strict";
import { formatAmount } from "./amounts.ts";

test("stroop amounts are written with all 7 decimals", () => {
  assert.equal(formatAmount(0n), "0.0000000");
  assert.equal(formatAmount(30n), "0.0000030");
  assert.equal(formatAmount(-2n), "-0.0000002");
  assert.equal(formatAmount(1_234_567_890_123n), "123456.7890123");
});
