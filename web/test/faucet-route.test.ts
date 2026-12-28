import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@stellar/stellar-sdk";
import { GET, POST, resetFaucetRateLimits } from "../app/api/faucet/route.ts";

test("the faucet route rejects GET requests to prevent side-effect prefetching", async () => {
  const response = await GET();
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "POST");
});

test("the faucet route refuses anything that is not an account address, without calling out", async (t) => {
  resetFaucetRateLimits();
  const called: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    called.push(url);
    return new Response("");
  });
  for (const address of ["", "nope", "CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF"]) {
    const response = await POST(
      new Request("http://localhost/api/faucet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address }),
      }),
    );
    assert.equal(response.status, 400, address);
  }
  assert.deepEqual(called, []);
});

test("the faucet route rate-limits repeated requests for the same account", async (t) => {
  resetFaucetRateLimits();
  t.mock.method(globalThis, "fetch", async () => new Response("AAAA", { status: 502 }));
  const address = Keypair.random().publicKey();
  const req = () =>
    POST(
      new Request("http://localhost/api/faucet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address }),
      }),
    );
  const first = await req();
  assert.equal(first.status, 502);
  const second = await req();
  assert.equal(second.status, 429);
});

test("the faucet route enforces a global cap even when addresses and IP headers rotate", async (t) => {
  resetFaucetRateLimits();
  t.mock.method(globalThis, "fetch", async () => new Response("AAAA", { status: 502 }));
  let blocked = false;
  for (let i = 0; i < 35; i++) {
    const res = await POST(
      new Request("http://localhost/api/faucet", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": `203.0.113.${i + 1}` },
        body: JSON.stringify({ address: Keypair.random().publicKey() }),
      }),
    );
    if (res.status === 429) {
      blocked = true;
      break;
    }
  }
  assert.equal(blocked, true);
});
