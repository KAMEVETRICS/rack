import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { formatAmount, loadOrCreateKeypair } from "../src/config.ts";

test("a testnet key is made once, readable only by its owner, then reused", () => {
  const dir = path.join(mkdtempSync(path.join(tmpdir(), "keys-")), ".secrets");
  const first = loadOrCreateKeypair("deployer", dir);
  const second = loadOrCreateKeypair("deployer", dir);
  assert.equal(second.publicKey(), first.publicKey());
  assert.equal(statSync(path.join(dir, "deployer.secret")).mode & 0o777, 0o600);
});

test("stroop amounts are written with all 7 decimals", () => {
  assert.equal(formatAmount(0n), "0.0000000");
  assert.equal(formatAmount(30n), "0.0000030");
  assert.equal(formatAmount(-2n), "-0.0000002");
  assert.equal(formatAmount(1_234_567_890_123n), "123456.7890123");
});
