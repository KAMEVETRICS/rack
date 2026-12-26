import { test } from "node:test";
import assert from "node:assert/strict";
import { Problem, earned, marketNote, plainError, readOrderForm, short, showPrice } from "../lib/view.ts";

test("a filled-in form gives the amounts to send", () => {
  assert.deepEqual(readOrderForm("10", "0.2"), { usdc: 100_000_000n, xlm: 500_000_000n });
});

test("a badly typed form is refused before anything is signed, naming the field", () => {
  for (const [amount, price, message] of [
    ["", "0.2", /usdc to spend/i],
    ["10", "abc", /price/i],
    ["10", "0", /price/i],
    ["0.5", "0.2", /smallest order is 1 USDC/i],
  ] as const) {
    const form = readOrderForm(amount, price);
    assert.ok("problem" in form, `${amount} / ${price}`);
    assert.match(form.problem, message);
  }
});

test("rounding dust is not shown as a loss, a real loss is", () => {
  assert.equal(earned(100_000_030n, 100_000_000n), 30n);
  assert.equal(earned(99_999_990n, 100_000_000n), 0n);
  assert.equal(earned(99_000_000n, 100_000_000n), -1_000_000n);
});

test("the typed price is compared with the market price", () => {
  assert.match(marketNote(1_700_000n, 0.19), /0\.19 USDC now.*10\.5% lower/);
  assert.match(marketNote(2_000_000n, 0.19), /right away/);
  assert.equal(marketNote(2_000_000n, Number.NaN), "");
});

test("errors are turned into plain sentences", () => {
  assert.equal(plainError(new Error("refused: The order was already filled or cancelled.")), "The order was already filled or cancelled.");
  assert.match(plainError(new Error("The user rejected this request.")), /declined/i);
  assert.match(plainError({ message: "User declined access", code: -4 }), /declined/i);
  assert.match(plainError(new Error("HostError: Error(Contract, #10)\n  data: …")), /try again/i);
  assert.equal(plainError(new Error("Failed to fetch")), "Something went wrong: Failed to fetch");
});

test("amounts and prices are written without needless zeros", () => {
  assert.equal(short(100_000_000n), "10");
  assert.equal(short(588_235_295n), "58.8235295");
  assert.equal(short(30n), "0.000003");
  // The XLM was rounded up, so the price is a hair under what was typed.
  assert.equal(showPrice(100_000_000n, 588_235_295n), "0.17");
});

test("a sentence written for people is shown as it is", () => {
  assert.equal(plainError(new Problem("Install Freighter first.")), "Install Freighter first.");
});
