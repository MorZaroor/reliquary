import assert from "node:assert/strict";
import test from "node:test";
import { buildMarketBook, cachedUniqueQuote, marketQuoteFor, uniqueCacheKey, uniqueCacheStale } from "./market.js";
import type { EconomySnapshot } from "./economy.js";
import type { ItemSnapshot, PriceQuote } from "./types.js";

function item(partial: Partial<ItemSnapshot> & Pick<ItemSnapshot, "name" | "baseType" | "rarity">): ItemSnapshot {
  return {
    instanceId: "1",
    priceKey: "k",
    tabId: "dump",
    tabName: "Dump",
    tabPath: [],
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    itemClass: "Belt",
    ilvl: 40,
    stackSize: 1,
    identified: true,
    corrupted: false,
    implicits: [],
    lines: [],
    icon: "unique",
    ...partial,
  };
}

function snapshot(category: string, kind: "exchange" | "stash", items: EconomySnapshot["items"]): EconomySnapshot {
  return {
    league: "Standard",
    category,
    fetchedAt: "2026-12-20T00:00:00.000Z",
    kind,
    currencies: {},
    items,
  };
}

test("exchange listings price currency and similar stackables by name", () => {
  const book = buildMarketBook([
    snapshot("Currency", "exchange", [{
      id: "aug",
      name: "Orb of Augmentation",
      icon: null,
      divine: 0.02,
      chaos: 0.2,
      volume: 10,
      change: null,
      trend: [],
      pair: null,
      pairRate: null,
    }]),
  ]);
  const orb = item({ name: "Orb of Augmentation", baseType: "Orb of Augmentation", rarity: "Currency", tabName: "Currency", itemClass: "StackableCurrency", icon: "currency", stackSize: 5 });
  const quote = marketQuoteFor(orb, book);
  assert.equal(quote?.amount, 0.1);
  assert.equal(quote?.source, "ninja");
});

test("uniques match name, base type, and corruption", () => {
  const book = buildMarketBook([
    snapshot("UniqueAccessories", "stash", [{
      id: "hh",
      name: "Headhunter",
      icon: null,
      divine: 12,
      chaos: 96,
      volume: 3,
      change: null,
      trend: [],
      pair: null,
      pairRate: null,
      baseType: "Leather Belt",
      corrupted: false,
    }]),
  ]);
  const unique = item({ name: "Headhunter", baseType: "Leather Belt", rarity: "Unique" });
  assert.equal(marketQuoteFor(unique, book)?.divine, 12);
  assert.equal(marketQuoteFor({ ...unique, corrupted: true }, book), null);
});

test("a unique cache quote is reused until it is two days old", () => {
  const unique = item({ name: "Headhunter", baseType: "Leather Belt", rarity: "Unique" });
  const quote: PriceQuote = {
    priceKey: "old",
    source: "trade2",
    strategy: "trade_simple",
    amount: 4,
    currency: "divine",
    unitAmount: 4,
    divine: 4,
    exalted: null,
    chaos: 40,
    confidence: "high",
    listingCount: 2,
    linesUsed: [],
    linesSkipped: [],
    pricedAt: "2026-12-20T00:00:00.000Z",
  };
  const cache = { [uniqueCacheKey(unique)]: quote };
  const fresh = Date.parse("2026-12-21T00:00:00.000Z");
  const stale = Date.parse("2026-12-23T00:00:00.000Z");
  assert.equal(cachedUniqueQuote(unique, cache, fresh)?.amount, 4);
  assert.equal(uniqueCacheStale(unique, cache, stale), true);
  assert.equal(cachedUniqueQuote(unique, cache, stale), null);
});
