import { test } from "node:test";
import assert from "node:assert/strict";
import { planLadder } from "../lib/ladder.ts";

test("planLadder splits budget evenly across rungs with exact stroop conservation", () => {
  const plan = planLadder("10", "0.11", "0.09", 3, 0.12);
  assert.ok(!("problem" in plan));
  assert.equal(plan.rungs.length, 3);
  assert.equal(plan.totalUsdc, 100_000_000n);
  assert.equal(
    plan.rungs.reduce((sum, r) => sum + r.usdc, 0n),
    100_000_000n,
  );
  assert.equal(plan.rungs[0]!.limitStroops, 1_100_000n);
  assert.equal(plan.rungs[1]!.limitStroops, 1_000_000n);
  assert.equal(plan.rungs[2]!.limitStroops, 900_000n);
  assert.ok(plan.avgPrice > 0.09 && plan.avgPrice < 0.11);
});

test("planLadder enforces minimum 1 USDC per rung, valid range, and below-market top price", () => {
  const tooSmall = planLadder("2.5", "0.11", "0.09", 3, 0.12);
  assert.ok("problem" in tooSmall && /at least 3 USDC/i.test(tooSmall.problem));

  const inverted = planLadder("10", "0.09", "0.11", 3, 0.12);
  assert.ok("problem" in inverted && /higher than bottom/i.test(inverted.problem));

  const aboveMarket = planLadder("10", "0.13", "0.09", 3, 0.12);
  assert.ok("problem" in aboveMarket && /below market/i.test(aboveMarket.problem));

  const badCount = planLadder("10", "0.11", "0.09", 1, 0.12);
  assert.ok("problem" in badCount && /2 and 5/i.test(badCount.problem));
});
