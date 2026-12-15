import assert from "node:assert/strict";
import test from "node:test";
import { diffSnapshots } from "./diff.js";
import { buildFixture } from "./fixture.js";
import { comparePriceDesc, formatAmount, formatQuote } from "./format.js";
import { parseRateHeader, parseRateRules, nextDelayMs } from "./rateLimit.js";
import { resolveStrategy } from "./strategy.js";
import type { PriceQuote } from "./types.js";

test("fixture change is a dirty diff", () => {
  const before = buildFixture(0, "Standard");
  const after = buildFixture(1, "Standard");
  const diff = diffSnapshots(before, after);
  assert.equal(diff.dirty, true);
  assert.ok(diff.added.some((item) => item.instanceId === "tablet-3"));
  assert.ok(diff.changed.some((item) => item.instanceId === "tablet-1" || item.instanceId === "currency-ex"));
});

test("strategy sends tablets and rares to trade and currency to ninja", () => {
  const stash = buildFixture(0, "Standard");
  const tablet = stash.items.find((item) => item.instanceId === "tablet-1");
  const orb = stash.items.find((item) => item.instanceId === "currency-ex");
  const unique = stash.items.find((item) => item.instanceId === "unique-1");
  assert.ok(tablet && orb && unique);
  assert.equal(resolveStrategy(tablet, "auto"), "trade_full");
  const misread = { ...tablet, itemClass: "Currency", rarity: "Currency", icon: "currency" as const, name: "Generic Augment", baseType: "Generic Augment" };
  assert.equal(resolveStrategy(misread, "auto"), "trade_full");
  assert.equal(resolveStrategy(orb, "auto"), "ninja");
  assert.equal(resolveStrategy(unique, "auto"), "trade_simple");
  const namedUnique = { ...unique, lines: [{ text: "Creates Consecrated Ground on use", values: [] }] };
  assert.equal(resolveStrategy(namedUnique, "auto"), "trade_simple");
  assert.equal(resolveStrategy(namedUnique, "trade_full"), "trade_simple");
  assert.equal(resolveStrategy(namedUnique, "ninja"), "trade_simple");
  assert.equal(resolveStrategy(orb, "trade_full"), "trade_full");
});

test("rate header parsing and conservative budget", () => {
  const policy = parseRateHeader("10:5:60");
  assert.deepEqual(policy, { hits: 10, windowMs: 5000, penaltyMs: 60000 });
  assert.ok(policy);
  const wait = nextDelayMs(10_000, [9600, 9700, 9800, 9900, 9950], policy, "conservative", 0);
  assert.ok(wait > 0);
  const rules = parseRateRules("5:10:60,15:60:120");
  assert.equal(rules.length, 2);
  assert.equal(rules[1]?.penaltyMs, 120_000);
  const now = 60_000;
  const recent = Array.from({ length: 8 }, () => now - 30_000);
  assert.ok(nextDelayMs(now, recent, rules, "balanced", 0) > 5000);
});

test("quote shows the listing currency and the other equivalents", () => {
  const quote: PriceQuote = {
    priceKey: "abc",
    source: "trade2",
    strategy: "trade_full",
    amount: 3,
    currency: "exalted",
    unitAmount: 3,
    divine: 0.4,
    exalted: 3,
    chaos: 48,
    confidence: "medium",
    listingCount: 2,
    linesUsed: [],
    linesSkipped: [],
    pricedAt: new Date().toISOString(),
  };
  assert.equal(formatQuote(quote), "3 exalted (≈ 0.4 divine · ≈ 48 chaos)");
  assert.equal(formatAmount(12.5), "12.5");
  const divine = { ...quote, amount: 1, currency: "divine", chaos: 9.5 };
  const chaos = { ...quote, amount: 10, currency: "chaos", chaos: 10 };
  assert.ok(comparePriceDesc(chaos, divine) < 0);
  assert.ok(comparePriceDesc(undefined, chaos) > 0);
  assert.equal(comparePriceDesc(undefined, undefined), 0);
});
