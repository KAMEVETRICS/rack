import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadOrCreateKeypair } from "../src/config.ts";

test("a testnet key is made once, readable only by its owner, then reused", (t) => {
  const dir = path.join(mkdtempSync(path.join(tmpdir(), "keys-")), ".secrets");
  const first = loadOrCreateKeypair("deployer", dir);
  const second = loadOrCreateKeypair("deployer", dir);
  assert.equal(second.publicKey(), first.publicKey());
  // Windows has no Unix file modes: Node reports 0o666 there for any writable file.
  if (process.platform === "win32") {
    t.diagnostic("owner-only permissions not checked: Windows has no Unix file modes");
    return;
  }
  assert.equal(statSync(path.join(dir, "deployer.secret")).mode & 0o777, 0o600);
});
