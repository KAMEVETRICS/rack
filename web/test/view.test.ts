import { test } from "node:test";
import assert from "node:assert/strict";
import { contract } from "@stellar/stellar-sdk";
import {
  Problem,
  assessOrderHealth,
  discountPercent,
  earned,
  effectiveEntryPrice,
  estimateYieldUsdc,
  formatApy,
  formatCompactUsd,
  marketNote,
  overpays,
  plainError,
  priceForDiscount,
  readOrderForm,
  short,
  showPrecisePrice,
  showPrice,
  suggestPrice,
  walletError,
} from "../lib/view.ts";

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
  assert.match(marketNote(2_000_000n, 0.19), /choose a price below it/);
  assert.equal(marketNote(2_000_000n, Number.NaN), "");
});

test("a price that is not below today's is refused, since a fill pays the typed price", () => {
  assert.equal(overpays(17_000_000n, 0.19), true); // 1.7 typed for 0.17
  assert.equal(overpays(1_900_000n, 0.19), true);
  assert.equal(overpays(1_700_000n, 0.19), false);
  assert.equal(overpays(17_000_000n, Number.NaN), false); // no market price to compare with
});

test("the price hint is a little under today's, so it would not be refused", () => {
  assert.equal(suggestPrice(0.117), "0.105");
  assert.equal(suggestPrice(Number.NaN), "0.10"); // no market price
});

test("errors are turned into plain sentences", () => {
  assert.equal(plainError(new Error("refused: The order was already filled or cancelled.")), "The order was already filled or cancelled.");
  assert.match(plainError(new contract.AssembledTransaction.Errors.UserRejected("User rejected")), /declined/i);
  assert.match(plainError({ message: "User declined access", code: -4 }), /declined/i);
  assert.match(plainError(new Error("HostError: Error(Contract, #13)\n  data: …")), /trustline/i);
  assert.match(plainError(new Error("HostError: Error(Contract, #10)\n  data: …")), /try again/i);
  assert.equal(plainError(new Error("Failed to fetch")), "Something went wrong: Failed to fetch");
  assert.equal(
    plainError(new Error("Transaction rejected by network")),
    "Something went wrong: Transaction rejected by network",
  );
  assert.equal(plainError(new Error("Connection declined")), "Something went wrong: Connection declined");
});

test("wallet errors only claim a wallet decline for rejections or code -4", () => {
  assert.match(plainError(walletError({ message: "User declined access", code: -4 })), /declined/i);
  assert.match(plainError(walletError(new Error("The user rejected this request."))), /declined/i);
  assert.equal(plainError(walletError({ message: "Wallet is locked", code: -1 })), "Something went wrong: Wallet is locked");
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

test("discount and yield formatting helpers stay accurate", () => {
  assert.ok(Math.abs(discountPercent(1_800_000n, 0.2) - 10) < 1e-6);
  assert.equal(priceForDiscount(0.2, 10), "0.18");
  assert.equal(priceForDiscount(Number.NaN, 10), "");
  assert.ok(Math.abs(estimateYieldUsdc(1_000_000_000n, 10, 365) - 10) < 1e-6);
  assert.equal(formatCompactUsd(152_142_209.88), "$152.14M");
  assert.equal(formatCompactUsd(12_400), "$12.40K");
  assert.equal(formatApy(4.823), "4.82%");
  assert.equal(formatApy(null), "—");
});

test("assessOrderHealth classifies ready, limited, waiting, frozen, and principal shortfall", () => {
  assert.equal(
    assessOrderHealth(100_000_000n, 100_000_000n, { status: "Active", utilizationPct: 70, availableUsdc: 50_000 }).level,
    "ready",
  );
  assert.equal(
    assessOrderHealth(100_000_000n, 100_000_000n, { status: "Active", utilizationPct: 92, availableUsdc: 50_000 }).level,
    "limited",
  );
  assert.equal(
    assessOrderHealth(100_000_000n, 100_000_000n, { status: "On ice", utilizationPct: 50, availableUsdc: 50_000 }).level,
    "limited",
  );
  assert.equal(
    assessOrderHealth(100_000_000n, 100_000_000n, { status: "Active", utilizationPct: 99, availableUsdc: 5 }).level,
    "waiting",
  );
  assert.equal(
    assessOrderHealth(100_000_000n, 100_000_000n, { status: "Frozen", utilizationPct: 15, availableUsdc: 50_000 }).level,
    "waiting",
  );
  assert.equal(
    assessOrderHealth(99_000_000n, 100_000_000n, { status: "Active", utilizationPct: 50, availableUsdc: 50_000 }).level,
    "shortfall",
  );
});

test("effectiveEntryPrice lowers the entry price by Blend interest earned", () => {
  // 1000 USDC deposit, 4.50 USDC earned, 10,000 XLM bought -> $0.09955 effective entry
  const eff = effectiveEntryPrice(10_000_000_000n, 45_000_000n, 100_000_000_000n);
  assert.ok(Math.abs(eff - 0.09955) < 1e-9, `got ${eff}`);
  assert.equal(showPrecisePrice(eff), "0.09955");
});
