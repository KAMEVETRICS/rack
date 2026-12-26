import { test } from "node:test";
import assert from "node:assert/strict";
import { formatAmount, toStroops, xlmForPrice } from "./amounts.ts";

test("stroop amounts are written with all 7 decimals", () => {
  assert.equal(formatAmount(0n), "0.0000000");
  assert.equal(formatAmount(30n), "0.0000030");
  assert.equal(formatAmount(-2n), "-0.0000002");
  assert.equal(formatAmount(1_234_567_890_123n), "123456.7890123");
});

test("typed amounts become stroops", () => {
  assert.equal(toStroops("10"), 100_000_000n);
  assert.equal(toStroops(" 0.17 "), 1_700_000n);
  assert.equal(toStroops(".5"), 5_000_000n);
  assert.equal(toStroops("1234567.1234567"), 12_345_671_234_567n);
});

test("typed amounts that are not a positive number with up to 7 decimals are refused", () => {
  for (const [text, reason] of [
    ["", /enter/i],
    ["   ", /enter/i],
    ["0", /more than 0/i],
    ["0.0000000", /more than 0/i],
    ["-5", /more than 0/i],
    ["1.00000001", /7 decimal/i],
    ["1,5", /digits/i],
    ["1e5", /digits/i],
    ["ten", /digits/i],
    [".", /digits/i],
  ] as const) {
    assert.throws(() => toStroops(text), reason, JSON.stringify(text));
  }
});

test("the XLM asked for is rounded up, so the price paid is never above the typed one", () => {
  // 10 USDC at 0.17 is 58.8235294117... XLM.
  assert.equal(xlmForPrice(100_000_000n, 1_700_000n), 588_235_295n);
  assert.equal(xlmForPrice(100_000_000n, 2_000_000n), 500_000_000n);
});
