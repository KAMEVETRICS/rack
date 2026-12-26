import { test } from "node:test";
import assert from "node:assert/strict";
import { GET } from "../app/api/faucet/route.ts";

test("the faucet route refuses anything that is not an account address, without calling out", async (t) => {
  const called: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    called.push(url);
    return new Response("");
  });
  for (const address of ["", "nope", "CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF"]) {
    const response = await GET(new Request(`http://localhost/api/faucet?address=${address}`));
    assert.equal(response.status, 400, address);
  }
  assert.deepEqual(called, []);
});
