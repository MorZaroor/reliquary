import assert from "node:assert/strict";
import test from "node:test";
import { isInventoryCurrency, itemIsIgnored, quoteForItem, shouldAutoPriceInventoryItem } from "./inventory.js";
import type { ItemSnapshot, PriceQuote } from "./types.js";

function item(mods: { implicit?: string[]; lines?: string[] }, priceKey = "current"): ItemSnapshot {
  const line = (text: string) => ({ text, values: [] as number[] });
  return {
    instanceId: "1",
    priceKey,
    tabId: "bag",
    tabName: "Inventory",
    tabPath: [],
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    name: "Gold Gloves",
    baseType: "Gold Gloves",
    rarity: "Magic",
    itemClass: "Armours",
    ilvl: 70,
    stackSize: 1,
    identified: true,
    corrupted: false,
    implicits: (mods.implicit ?? []).map(line),
    lines: (mods.lines ?? []).map(line),
    icon: "gear",
  };
}

function quote(partial: Partial<PriceQuote> & Pick<PriceQuote, "priceKey" | "linesUsed" | "linesSkipped">): PriceQuote {
  return {
    source: "trade2",
    strategy: "trade_full",
    amount: 1,
    currency: "exalted",
    unitAmount: 1,
    divine: null,
    exalted: 1,
    chaos: 0.03,
    confidence: "medium",
    listingCount: 2,
    pricedAt: "2026-12-02T11:32:00.000Z",
    ...partial,
  };
}

test("tablets are priced instead of being treated as currency", () => {
  const tablet = item({ lines: ["Map has 20% increased Pack Size"] });
  tablet.name = "Breach Tablet";
  tablet.baseType = "Breach Tablet";
  tablet.itemClass = "Tablet";
  tablet.icon = "tablet";
  assert.equal(isInventoryCurrency(tablet), false);
  assert.equal(shouldAutoPriceInventoryItem(tablet), true);

  const misread = { ...tablet, itemClass: "Currency", rarity: "Currency", icon: "currency" as const };
  assert.equal(isInventoryCurrency(misread), false);
  assert.equal(shouldAutoPriceInventoryItem(misread), true);

  const generic = { ...tablet, name: "Generic Augment", baseType: "Generic Augment", itemClass: "Currency", rarity: "Currency", icon: "currency" as const };
  assert.equal(isInventoryCurrency(generic), false);

  const orb = { ...tablet, name: "Exalted Orb", baseType: "Exalted Orb", itemClass: "StackableCurrency", rarity: "Currency", icon: "currency" as const, lines: [] };
  assert.equal(isInventoryCurrency(orb), true);
  assert.equal(shouldAutoPriceInventoryItem(orb), false);
});

test("an exact price still applies when only the line wording changed", () => {
  const gloves = item({ lines: ["Gain 59 Life per enemy killed"] });
  const prices = {
    old: quote({ priceKey: "old", linesUsed: ["Gain 59 Life per Enemy Killed"], linesSkipped: [] }),
  };
  assert.equal(quoteForItem(gloves, prices)?.priceKey, "old");
});

test("a price that skipped mods is not reused", () => {
  const waystone = item({ lines: ["-7% maximum Player Resistances", "10% more Pack size", "25% more Waystones found in Area"] });
  const prices = {
    old: quote({
      priceKey: "old",
      linesUsed: ["-7% maximum Player Resistances"],
      linesSkipped: ["10% more Pack size", "25% more Waystones found in Area"],
      confidence: "low",
    }),
  };
  assert.equal(quoteForItem(waystone, prices), undefined);
});

test("two exact prices for the same mods are left alone", () => {
  const amber = item({ implicit: ["+15 to Strength"], lines: ["29% increased Spell Damage", "+16% to Chaos Resistance"] });
  const prices = {
    a: quote({ priceKey: "a", linesUsed: ["+15 to Strength", "29% increased Spell Damage", "+16% to Chaos Resistance"], linesSkipped: [] }),
    b: quote({ priceKey: "b", linesUsed: ["+15 to Strength", "29% increased Spell Damage", "+16% to Chaos Resistance"], linesSkipped: [] }),
  };
  assert.equal(quoteForItem(amber, prices), undefined);
});

test("ignored bag cells skip auto pricing", () => {
  const gloves = item({ lines: ["Gain 59 Life per enemy killed"] });
  gloves.x = 2;
  gloves.y = 1;
  gloves.w = 2;
  gloves.h = 2;
  assert.equal(itemIsIgnored(gloves, ["2,1"]), true);
  assert.equal(shouldAutoPriceInventoryItem(gloves, ["2,1"]), false);
  assert.equal(shouldAutoPriceInventoryItem(gloves, ["0,0"]), true);
});

test("the price stored for the current item wins", () => {
  const gloves = item({ lines: ["Gain 59 Life per enemy killed"] }, "current");
  const prices = {
    current: quote({ priceKey: "current", amount: 2, linesUsed: ["something else"], linesSkipped: ["nope"] }),
    old: quote({ priceKey: "old", linesUsed: ["Gain 59 Life per enemy killed"], linesSkipped: [] }),
  };
  assert.equal(quoteForItem(gloves, prices)?.priceKey, "current");
});
