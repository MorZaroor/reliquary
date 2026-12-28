import assert from "node:assert/strict";
import test from "node:test";
import { ECONOMY_CATEGORIES, economyCategory, economyIcon, economyRefreshAllLabel, economyValue, formatEconomyAmount, leagueCurrencyRates, parseEconomy, withSavedCurrencyRates } from "./economy.js";

test("an exchange overview becomes searchable prices", () => {
  const snapshot = parseEconomy("Forbidden Rites", "Currency", {
    core: { primary: "divine", rates: { chaos: 10 } },
    items: [
      { id: "chaos", name: "Chaos Orb", image: "/gen/image/chaos.png" },
      { id: "annul", name: "Orb of Annulment", image: "https://poe.ninja/gen/image/annul.png" },
    ],
    lines: [
      { id: "chaos", primaryValue: 0.1, volumePrimaryValue: 50, sparkline: { totalChange: 4.5 } },
      { id: "annul", primaryValue: 0.5, volumePrimaryValue: 2, sparkline: { totalChange: -3 } },
      { id: "missing", primaryValue: 1 },
    ],
  }, "2026-12-11T06:00:00.000Z");
  assert.equal(snapshot.league, "Forbidden Rites");
  assert.equal(snapshot.category, "Currency");
  assert.equal(snapshot.items.length, 2);
  assert.deepEqual(snapshot.items[0], {
    id: "chaos",
    name: "Chaos Orb",
    icon: "https://web.poecdn.com/gen/image/chaos.png",
    divine: 0.1,
    chaos: 1,
    volume: 50,
    change: 4.5,
    trend: [],
    pair: null,
    pairRate: null,
    category: "Currency",
  });
  assert.equal(snapshot.items[1]?.chaos, 5);
  assert.equal(snapshot.items[1]?.change, -3);
  assert.equal(snapshot.items[1]?.icon, "https://web.poecdn.com/gen/image/annul.png");
});

test("prices stay in divine when poe.ninja omits the chaos rate", () => {
  const snapshot = parseEconomy("Standard", "Essences", {
    core: { rates: {} },
    items: [{ id: "greed", name: "Essence of Greed" }],
    lines: [{ id: "greed", primaryValue: 0.02 }],
  }, "2026-12-11T06:00:00.000Z");
  assert.equal(snapshot.items[0]?.chaos, null);
  assert.equal(snapshot.items[0]?.volume, null);
  assert.equal(snapshot.items[0]?.change, null);
  assert.equal(economyCategory("Essences")?.label, "Essences");
  assert.equal(economyCategory("Gear"), null);
  assert.equal(economyIcon("not-a-url"), null);
  assert.equal(formatEconomyAmount(7989), "8.0k");
  assert.equal(formatEconomyAmount(16000), "16k");
});

test("the value column is the busiest trade, expensive or cheap", () => {
  const snapshot = parseEconomy("Forbidden Rites", "Currency", {
    core: {
      rates: { chaos: 10.28 },
      items: [
        { id: "divine", name: "Divine Orb", image: "/gen/image/divine.png" },
        { id: "chaos", name: "Chaos Orb", image: "/gen/image/chaos.png" },
      ],
    },
    items: [
      { id: "mirror", name: "Mirror of Kalandra", image: "/gen/image/mirror.png" },
      { id: "chaos", name: "Chaos Orb", image: "/gen/image/chaos.png" },
    ],
    lines: [
      { id: "mirror", primaryValue: 7989, maxVolumeCurrency: "divine", maxVolumeRate: 0.0001252, sparkline: { totalChange: 25, data: [1, 25] } },
      { id: "chaos", primaryValue: 0.09724, maxVolumeCurrency: "divine", maxVolumeRate: 10.28 },
    ],
  }, "2026-12-11T06:00:00.000Z");
  const mirror = economyValue(snapshot.items[0]!, snapshot.currencies);
  assert.equal(Math.round(mirror?.payAmount ?? 0), 7987);
  assert.equal(mirror?.pay.name, "Divine Orb");
  assert.equal(mirror?.pay.icon, "https://web.poecdn.com/gen/image/divine.png");
  assert.equal(mirror?.receiveAmount, 1);
  assert.equal(mirror?.receive.name, "Mirror of Kalandra");
  const chaos = economyValue(snapshot.items[1]!, snapshot.currencies);
  assert.equal(chaos?.payAmount, 1);
  assert.equal(chaos?.pay.name, "Divine Orb");
  assert.equal(chaos?.receiveAmount, 10.28);
  assert.equal(chaos?.receive.icon, "https://web.poecdn.com/gen/image/chaos.png");
  assert.deepEqual(snapshot.items[0]?.trend, [1, 25]);
});

test("a unique stash overview keeps the base type and corruption", () => {
  const snapshot = parseEconomy("Forbidden Rites", "UniqueAccessories", {
    core: { rates: { chaos: 8 } },
    lines: [
      { name: "Headhunter", baseType: "Leather Belt", corrupted: false, primaryValue: 12, listingCount: 4, sparkLine: { totalChange: 2 } },
    ],
  }, "2026-12-11T06:00:00.000Z", "stash");
  assert.equal(snapshot.kind, "stash");
  assert.equal(snapshot.items[0]?.name, "Headhunter");
  assert.equal(snapshot.items[0]?.baseType, "Leather Belt");
  assert.equal(snapshot.items[0]?.corrupted, false);
  assert.equal(snapshot.items[0]?.chaos, 96);
});

test("refresh all progress names the current category and count", () => {
  assert.equal(economyRefreshAllLabel(null), `1/${ECONOMY_CATEGORIES.length}`);
  assert.equal(economyRefreshAllLabel({
    league: "Forbidden Rites",
    category: "Fragments",
    label: "Fragments",
    index: 1,
    total: 24,
    snapshot: null,
  }), "Fragments 2/24");
});

test("a Currency overview saves the exalted and chaos rates", () => {
  const snapshot = parseEconomy("Conquerors of Wraeclast", "Currency", {
    core: { primary: "divine", rates: { exalted: 353.9, chaos: 19.81 } },
    items: [
      { id: "exalted", name: "Exalted Orb" },
      { id: "chaos", name: "Chaos Orb" },
    ],
    lines: [
      { id: "exalted", primaryValue: 0.002826 },
      { id: "chaos", primaryValue: 0.05048 },
    ],
  }, "2026-12-28T00:00:00.000Z");
  assert.equal(snapshot.rates?.exalted, 353.9);
  assert.equal(snapshot.rates?.chaos, 19.81);
  assert.equal(snapshot.items[0]?.divine, 0.002826);
});

test("an older Currency snapshot fills a missing exalted rate from the Exalted Orb listing", () => {
  const filled = withSavedCurrencyRates({
    league: "Conquerors of Wraeclast",
    category: "Currency",
    fetchedAt: "2026-12-20T00:00:00.000Z",
    currencies: {},
    items: [{
      id: "exalted",
      name: "Exalted Orb",
      icon: null,
      divine: 0.002826,
      chaos: 0.056,
      volume: 1,
      change: null,
      trend: [],
      pair: null,
      pairRate: null,
    }],
  });
  assert.ok(filled.rates?.exalted);
  assert.ok(Math.abs((filled.rates?.exalted ?? 0) - 1 / 0.002826) < 1e-9);
  assert.equal(leagueCurrencyRates([filled]).exaltedPerDivine, filled.rates?.exalted);
  const exaltedPrimary = withSavedCurrencyRates(parseEconomy("Standard", "Currency", {
    core: { primary: "exalted", rates: { divine: 0.03607, chaos: 0.5 } },
    items: [{ id: "exalted", name: "Exalted Orb" }],
    lines: [{ id: "exalted", primaryValue: 1 }],
  }, "2026-12-28T00:00:00.000Z"));
  assert.equal(exaltedPrimary.rates?.exalted, null);
  const other = withSavedCurrencyRates({
    ...filled,
    category: "Essences",
    rates: undefined,
  });
  assert.equal(other.rates, undefined);
});
