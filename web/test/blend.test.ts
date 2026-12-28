import { test } from "node:test";
import assert from "node:assert/strict";
import { computeBlendStats, decodePoolStatus } from "../lib/blend.ts";

test("computeBlendStats derives supply APR/APY, utilization, and available liquidity", () => {
  const stats = computeBlendStats(
    {
      config: {
        decimals: 7,
        util: 7_500_000, // 75% target
        max_util: 9_500_000,
        r_base: 100_000, // 1%
        r_one: 400_000, // +4% up to target
        r_two: 5_000_000, // +50% up to 95%
        r_three: 15_000_000,
      },
      data: {
        b_rate: 1_000_000_000_000n, // 1.0
        d_rate: 1_000_000_000_000n, // 1.0
        ir_mod: 10_000_000n, // 1.0x
        b_supply: 1_000_000_0000000n, // 1,000,000 USDC
        d_supply: 750_000_0000000n, // 750,000 USDC borrowed (75% util)
      },
    },
    1_000_000, // 10% backstop take rate
  );

  // At 75% target util: borrowApr = (1% + 4%) * 1.0 = 5%.
  // supplyApr = 5% * 0.75 * 0.90 = 3.375%.
  assert.equal(stats.utilizationPct, 75);
  assert.equal(stats.totalSuppliedUsdc, 1_000_000);
  assert.equal(stats.availableUsdc, 250_000);
  assert.ok(Math.abs(stats.supplyAprPct - 3.375) < 1e-6, `got ${stats.supplyAprPct}`);
  assert.ok(stats.supplyApyPct > stats.supplyAprPct, "compounded APY should exceed APR");
});

test("computeBlendStats returns 0% yield when nothing is supplied or borrowed", () => {
  const stats = computeBlendStats(
    {
      config: { decimals: 7, util: 7_500_000, max_util: 9_500_000, r_base: 100_000, r_one: 400_000, r_two: 5_000_000, r_three: 15_000_000 },
      data: { b_rate: 1_000_000_000_000n, d_rate: 1_000_000_000_000n, ir_mod: 10_000_000n, b_supply: 0n, d_supply: 0n },
    },
    1_000_000,
  );
  assert.equal(stats.utilizationPct, 0);
  assert.equal(stats.supplyApyPct, 0);
  assert.equal(stats.availableUsdc, 0);
  assert.equal(stats.status, "Active");
});

test("decodePoolStatus maps Blend v2 status codes to Active, On ice, and Frozen", () => {
  assert.equal(decodePoolStatus(0), "Active");
  assert.equal(decodePoolStatus(1), "Active");
  assert.equal(decodePoolStatus(2), "On ice");
  assert.equal(decodePoolStatus(3), "On ice");
  assert.equal(decodePoolStatus(4), "Frozen");
  assert.equal(decodePoolStatus(5), "Frozen");
});
