import assert from "node:assert/strict";
import test from "node:test";
import { resolveStrategy } from "../core/strategy.js";
import type { ItemSnapshot } from "../core/types.js";
import { livePricer } from "./live.js";
import { findExchangePrice, ninjaCategory, parseExchange } from "./ninja.js";

test("exchange overview prices are divine per item", () => {
  const overview = parseExchange({
    core: { primary: "divine", rates: { exalted: 200, chaos: 2 } },
    items: [{ id: "exalted", name: "Exalted Orb" }],
    lines: [{ id: "exalted", primaryValue: 0.005 }],
  });
  assert.equal(overview.primary, "divine");
  assert.equal(overview.rates.chaosPerDivine, 2);
  assert.equal(overview.rates.chaosPerExalted, 0.01);
  assert.equal(findExchangePrice(overview, "exalted orb")?.divine, 0.005);
});

test("bulk items choose a ninja category and gear does not", () => {
  const bulk = { itemClass: "SoulCores", rarity: "Currency", icon: "currency" };
  assert.equal(ninjaCategory({ ...bulk, name: "Adept Rune", baseType: "Adept Rune" }), "Runes");
  assert.equal(ninjaCategory({ name: "Divine Orb", baseType: "Divine Orb", itemClass: "StackableCurrency", rarity: "Currency", icon: "currency" }), "Currency");
  assert.equal(ninjaCategory({ name: "Breach Splinter", baseType: "Breach Splinter", itemClass: "Currency", rarity: "Currency", icon: "currency" }), "Breach");
  assert.equal(ninjaCategory({ name: "Breachstone", baseType: "Breachstone", itemClass: "MapFragments", rarity: "Normal", icon: "gear" }), "Breach");
  assert.equal(ninjaCategory({ name: "Deadly Fate", baseType: "Deadly Fate", itemClass: "Ultimatum", rarity: "Normal", icon: "gear" }), "Fragments");
  assert.equal(ninjaCategory({ name: "Simulacrum Splinter", baseType: "Simulacrum Splinter", itemClass: "Currency", rarity: "Currency", icon: "currency" }), "Fragments");
  assert.equal(ninjaCategory({ name: "Djinn Barya", baseType: "Djinn Barya", itemClass: "Sanctum", rarity: "Normal", icon: "currency" }), null);
  assert.equal(ninjaCategory({ name: "Inscribed Ultimatum", baseType: "Inscribed Ultimatum", itemClass: "Ultimatum", rarity: "Normal", icon: "currency" }), null);
  assert.equal(ninjaCategory({ name: "Honour Collar", baseType: "Amber Amulet", itemClass: "Amulets", rarity: "Rare", icon: "gear" }), null);
  assert.equal(ninjaCategory({ name: "Crimson Iron", baseType: "Crimson Iron", itemClass: "StackableCurrency", rarity: "Currency", icon: "currency" }), "Forgemarks");
});

test("an item poe.ninja does not list is priced with a trade search", async () => {
  const item: ItemSnapshot = {
    instanceId: "barya",
    priceKey: "barya",
    tabId: "trials",
    tabName: "Sekhemas",
    tabPath: [],
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    name: "Djinn Barya",
    baseType: "Djinn Barya",
    rarity: "Normal",
    itemClass: "Sanctum",
    ilvl: 0,
    stackSize: 1,
    identified: true,
    corrupted: false,
    implicits: [],
    lines: [],
    icon: "currency",
  };
  const fetchImpl = (async (url: string) => {
    const target = String(url);
    if (target.includes("poe.ninja")) {
      return new Response(JSON.stringify({ core: { primary: "divine", rates: { chaos: 10, exalted: 100 } }, items: [], lines: [] }));
    }
    if (target.includes("/stats")) {
      return new Response(JSON.stringify({ result: [{ id: "explicit", entries: [{ id: "explicit.stat_1", text: "unused", type: "explicit" }] }] }));
    }
    if (target.includes("/search/")) {
      return new Response(JSON.stringify({ id: "search", result: ["listing"], total: 1 }), { status: 200 });
    }
    if (target.includes("/fetch/")) {
      return new Response(JSON.stringify({ result: [{ id: "listing", listing: { price: { amount: 12, currency: "exalted" } } }] }));
    }
    throw new Error(target);
  }) as typeof fetch;
  assert.equal(resolveStrategy(item, "auto"), "trade_simple");
  const quote = await livePricer({ fetchImpl, cookieHeader: () => "session=1" }).price(item, {
    league: "Forbidden Rites",
    strategy: "ninja",
    authed: true,
  });
  assert.equal(quote.source, "trade2");
  assert.equal(quote.strategy, "trade_simple");
  assert.equal(quote.amount, 12);
  assert.equal(quote.currency, "exalted");
});
