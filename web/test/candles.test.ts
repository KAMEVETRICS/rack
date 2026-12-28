import { test } from "node:test";
import assert from "node:assert/strict";
import { aggregateCandles, parseHorizonCandles, parseTimeframe } from "../lib/candles.ts";

test("parseTimeframe accepts 1m through 1d and falls back to 5m", () => {
  assert.equal(parseTimeframe("1m"), "1m");
  assert.equal(parseTimeframe("5m"), "5m");
  assert.equal(parseTimeframe("15m"), "15m");
  assert.equal(parseTimeframe("1h"), "1h");
  assert.equal(parseTimeframe("4h"), "4h");
  assert.equal(parseTimeframe("1D"), "1d");
  assert.equal(parseTimeframe("invalid"), "5m");
  assert.equal(parseTimeframe(null), "5m");
});

test("parseHorizonCandles sorts oldest-first and skips malformed records", () => {
  const candles = parseHorizonCandles([
    { timestamp: "2000", open: "0.12", high: "0.13", low: "0.11", close: "0.125" },
    { timestamp: "1000", open: "0.10", high: "0.11", low: "0.09", close: "0.105" },
    { timestamp: "3000", open: "0", high: "0.1", low: "0", close: "0.1" },
  ]);
  assert.deepEqual(candles, [
    { time: 1000, open: 0.1, high: 0.11, low: 0.09, close: 0.105 },
    { time: 2000, open: 0.12, high: 0.13, low: 0.11, close: 0.125 },
  ]);
});

test("aggregateCandles rolls 1h candles cleanly into 4h buckets", () => {
  const hour = 3_600_000;
  const rolled = aggregateCandles(
    [
      { time: 0, open: 0.1, high: 0.12, low: 0.09, close: 0.11 },
      { time: hour, open: 0.11, high: 0.14, low: 0.1, close: 0.13 },
      { time: 4 * hour, open: 0.13, high: 0.15, low: 0.12, close: 0.14 },
    ],
    4 * hour,
  );
  assert.deepEqual(rolled, [
    { time: 0, open: 0.1, high: 0.14, low: 0.09, close: 0.13 },
    { time: 4 * hour, open: 0.13, high: 0.15, low: 0.12, close: 0.14 },
  ]);
});
