import assert from "node:assert/strict";
import test from "node:test";
import { buildFixture } from "../core/fixture.js";
import { firstListedPrice } from "./live.js";
import { decodeTradeQuery, tradeQueryUrl } from "./link.js";
import { buildTradeQuery, matchLines, normalizeMod, tradeSearchUrl } from "./match.js";

test("the lowest listing is the first one the trade site returned", () => {
  const lowest = firstListedPrice(
    ["chaos-listing", "divine-listing"],
    [
      { id: "divine-listing", amount: 1, currency: "divine" },
      { id: "chaos-listing", amount: 10, currency: "chaos" },
    ],
  );
  assert.equal(lowest?.id, "chaos-listing");
  assert.equal(lowest?.amount, 10);
});

test("a trade search link round-trips the query", async () => {
  const query = {
    status: { option: "securable" as const },
    type: "Irradiated Tablet",
    filters: { type_filters: { filters: { rarity: { option: "rare" } } } },
  };
  const url = new URL(await tradeQueryUrl("Forbidden Rites", query));
  const token = url.pathname.split("/").pop() ?? "";
  assert.deepEqual(await decodeTradeQuery(token), query);
});

test("a trade search link opens that search on the trade site", () => {
  assert.equal(
    tradeSearchUrl("Forbidden Rites", "abc123"),
    "https://www.pathofexile.com/trade2/search/poe2/Forbidden%20Rites/abc123",
  );
});

test("a plural item line matches the trade site's singular stat", () => {
  const matched = matchLines(
    [{ text: "Has 2 Charm Slots", values: [2], group: "implicit" }],
    [{ id: "implicit.stat_charm", text: "Has # Charm Slot", type: "implicit" }],
  );
  assert.equal(matched.unmatched.length, 0);
  assert.equal(matched.matched[0]?.id, "implicit.stat_charm");
});

test("a unique search uses the name and not the mods", () => {
  const source = buildFixture(0, "Standard").items.find((entry) => entry.instanceId === "unique-1");
  assert.ok(source);
  const item = {
    ...source,
    name: "Sanguis Heroum",
    baseType: "Staunching Charm",
    lines: [{ text: "Creates Consecrated Ground on use", values: [], group: "explicit" as const }],
  };
  const stats = [{ id: "explicit.stat_ground", text: "Creates Consecrated Ground on use", type: "explicit" }];
  const simple = buildTradeQuery(item, stats, "simple");
  const full = buildTradeQuery(item, stats, "full");
  assert.equal(simple.query.name, "Sanguis Heroum");
  assert.equal(simple.query.type, "Staunching Charm");
  assert.equal(simple.query.stats, undefined);
  assert.equal(full.query.name, "Sanguis Heroum");
  assert.equal(full.query.stats, undefined);
});

test("a unique jewel is priced by name and by the skill it raises", () => {
  const source = buildFixture(0, "Standard").items.find((entry) => entry.instanceId === "unique-1");
  assert.ok(source);
  const item = {
    ...source,
    name: "Prism of Belief",
    baseType: "Diamond",
    rarity: "Unique",
    implicits: [],
    lines: [{ text: "+1 to Level of all Dread Banner Skills", values: [], group: "explicit" as const }],
  };
  const stats = [{ id: "explicit.stat_banner", text: "+# to Level of all Dread Banner Skills", type: "explicit" }];
  const query = buildTradeQuery(item, stats, "simple");
  assert.equal(query.query.name, "Prism of Belief");
  assert.equal(query.query.stats?.[0]?.filters[0]?.id, "explicit.stat_banner");
  assert.equal(query.query.stats?.[0]?.filters[0]?.value?.min, 0);
  assert.equal(query.query.stats?.[0]?.filters[0]?.value?.max, 2);
});

test("mod text normalizes numbers away", () => {
  assert.equal(normalizeMod("+92 to maximum Life"), normalizeMod("+80 to maximum Life"));
});

test("full trade query keeps matched tablet lines", () => {
  const item = buildFixture(1, "Standard").items.find((entry) => entry.instanceId === "tablet-1");
  assert.ok(item);
  const stats = [
    { id: "explicit.stat_pack", text: "Map has #% increased Pack Size", type: "explicit" },
    { id: "explicit.stat_quant", text: "Map has #% increased Quantity of Items", type: "explicit" },
  ];
  const matched = matchLines(item.lines, stats);
  assert.equal(matched.unmatched.length, 0);
  assert.equal(matched.matched[0]?.min, 16);
  assert.equal(matched.matched[0]?.max, 24);
  const query = buildTradeQuery(item, stats, "full");
  assert.equal(query.query.status.option, "securable");
  assert.equal(query.query.stats?.[0]?.filters.length, 2);
  assert.equal(query.sort.price, "asc");
});

test("a copied rare uses implicit, explicit, and crafted stat ids", () => {
  const item = buildFixture(1, "Forbidden Rites").items[0];
  item.baseType = "Ruby Ring";
  item.rarity = "Rare";
  item.implicits = [{ text: "+24% to Fire Resistance", values: [24], group: "implicit" }];
  item.lines = [
    { text: "+225 to Evasion Rating", values: [225], tier: 9, group: "prefix" },
    { text: "Adds 10 to 13 Physical Damage to Attacks", values: [10, 13], tier: 6, group: "prefix" },
    { text: "+20% to Maximum Quality", values: [20], crafted: true, group: "prefix" },
    { text: "+16% to all Elemental Resistances", values: [16], tier: 5, group: "suffix" },
    { text: "+33 to Strength", values: [33], tier: 8, group: "suffix" },
    { text: "12.1 Life Regeneration per second", values: [12.1], tier: 6, group: "suffix" },
  ];
  const texts = [
    ["implicit.stat_3372524247", "#% to Fire Resistance", "implicit"],
    ["explicit.stat_3372524247", "#% to Fire Resistance", "explicit"],
    ["explicit.stat_2144192055", "# to Evasion Rating", "explicit"],
    ["explicit.stat_3032590688", "Adds # to # Physical Damage to Attacks", "explicit"],
    ["explicit.stat_2039822488", "#% to Maximum Quality", "explicit"],
    ["crafted.stat_2039822488", "#% to Maximum Quality", "crafted"],
    ["explicit.stat_2901986750", "#% to all Elemental Resistances", "explicit"],
    ["explicit.stat_4080418644", "# to Strength", "explicit"],
    ["explicit.stat_3325883026", "# Life Regeneration per second", "explicit"],
  ] as const;
  const stats = texts.map(([id, text, type]) => ({ id, text, type }));
  const query = buildTradeQuery(item, stats, "full");
  const filters = query.query.stats?.[0]?.filters ?? [];
  const byId = Object.fromEntries(filters.map((filter) => [filter.id, filter.value]));
  assert.deepEqual(byId["implicit.stat_3372524247"], { min: 19, max: 29 });
  assert.deepEqual(byId["explicit.stat_2144192055"], { min: 180, max: 270 });
  assert.deepEqual(byId["explicit.stat_3032590688"], { min: 9, max: 14 });
  assert.deepEqual(byId["crafted.stat_2039822488"], { min: 16, max: 24 });
  assert.deepEqual(byId["explicit.stat_2901986750"], { min: 12, max: 20 });
  assert.deepEqual(byId["explicit.stat_4080418644"], { min: 26, max: 40 });
  assert.deepEqual(byId["explicit.stat_3325883026"], { min: 9, max: 15 });
  assert.equal(byId["explicit.stat_3372524247"], undefined);
  assert.equal(byId["explicit.stat_2039822488"], undefined);
  assert.equal(query.query.type, "Ruby Ring");
  assert.equal(query.query.filters?.type_filters.filters.rarity?.option, "rare");
});
