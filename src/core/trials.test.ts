import assert from "node:assert/strict";
import test from "node:test";
import { withPriceKey } from "./fingerprint.js";
import { cachedTrialQuote, isSharedTrialItem, trialCacheKey, trialCacheStale, withTrialFields } from "./trials.js";
import type { ItemSnapshot, PriceQuote } from "./types.js";

function draft(partial: Partial<ItemSnapshot> & Pick<ItemSnapshot, "name" | "baseType">): ItemSnapshot {
  return withPriceKey({
    instanceId: "1",
    tabId: "dump",
    tabName: "Dump",
    tabPath: [],
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    rarity: "Normal",
    itemClass: "Sanctum",
    ilvl: 80,
    stackSize: 1,
    identified: true,
    corrupted: false,
    implicits: [],
    lines: [],
    icon: "currency",
    ...partial,
  });
}

test("shared trial prices apply only to Djinn Barya and Inscribed Ultimatum", () => {
  assert.equal(isSharedTrialItem({ name: "Djinn Barya", baseType: "Djinn Barya" }), true);
  assert.equal(isSharedTrialItem({ name: "Inscribed Ultimatum", baseType: "Inscribed Ultimatum" }), true);
  assert.equal(isSharedTrialItem({ name: "Test of Strength Barya", baseType: "Test of Strength Barya" }), false);
  assert.equal(isSharedTrialItem({ name: "Test of Will Barya", baseType: "Test of Will Barya" }), false);
  assert.equal(isSharedTrialItem({ name: "Test of Cunning Barya", baseType: "Test of Cunning Barya" }), false);
  assert.equal(isSharedTrialItem({ name: "Test of Time Barya", baseType: "Test of Time Barya" }), false);
});

test("trial fields are read from printed item lines when the snapshot omitted them", () => {
  const item = withTrialFields(draft({
    name: "Inscribed Ultimatum",
    baseType: "Inscribed Ultimatum",
    lines: [
      { text: "Area Level: 75", values: [75] },
      { text: "Number of Trials: 10", values: [10] },
      { text: "Deadly", values: [] },
    ],
  }));
  assert.equal(item.areaLevel, 75);
  assert.equal(item.trials, 10);
  assert.equal(item.ultimatumHint, "Deadly");
});

test("the trial match key uses item level, Area Level, and Number of Trials", () => {
  const barya = draft({ name: "Djinn Barya", baseType: "Djinn Barya", ilvl: 80, areaLevel: 75, trials: 4 });
  const same = draft({ name: "Djinn Barya", baseType: "Djinn Barya", ilvl: 80, areaLevel: 75, trials: 4, instanceId: "2" });
  const otherLevel = draft({ name: "Djinn Barya", baseType: "Djinn Barya", ilvl: 79, areaLevel: 75, trials: 4 });
  const otherArea = draft({ name: "Djinn Barya", baseType: "Djinn Barya", ilvl: 80, areaLevel: 74, trials: 4 });
  const otherTrials = draft({ name: "Djinn Barya", baseType: "Djinn Barya", ilvl: 80, areaLevel: 75, trials: 3 });
  assert.equal(trialCacheKey(barya), "barya\u000080\u000075\u00004\u0000");
  assert.equal(trialCacheKey(barya), trialCacheKey(same));
  assert.notEqual(trialCacheKey(barya), trialCacheKey(otherLevel));
  assert.notEqual(trialCacheKey(barya), trialCacheKey(otherArea));
  assert.notEqual(trialCacheKey(barya), trialCacheKey(otherTrials));
});

test("an Inscribed Ultimatum match key also includes Deadly, Victorious, or Cowardly", () => {
  const deadly = draft({
    name: "Inscribed Ultimatum",
    baseType: "Inscribed Ultimatum",
    itemClass: "Ultimatum",
    ilvl: 80,
    areaLevel: 80,
    trials: 10,
    ultimatumHint: "Deadly",
  });
  const victorious = { ...deadly, ultimatumHint: "Victorious" as const };
  assert.equal(trialCacheKey(deadly), "ultimatum\u000080\u000080\u000010\u0000Deadly");
  assert.notEqual(trialCacheKey(deadly), trialCacheKey(victorious));
});

test("a saved trial price is reused until it is two days old", () => {
  const item = draft({ name: "Djinn Barya", baseType: "Djinn Barya", ilvl: 80, areaLevel: 75, trials: 4 });
  const quote: PriceQuote = {
    priceKey: "old",
    source: "trade2",
    strategy: "trade_simple",
    amount: 3,
    currency: "exalted",
    unitAmount: 3,
    divine: null,
    exalted: 3,
    chaos: 48,
    confidence: "low",
    listingCount: 2,
    linesUsed: [],
    linesSkipped: [],
    pricedAt: "2026-12-20T00:00:00.000Z",
  };
  const cache = { [trialCacheKey(item)!]: quote };
  const fresh = Date.parse("2026-12-21T00:00:00.000Z");
  const stale = Date.parse("2026-12-22T00:00:00.001Z");
  assert.equal(cachedTrialQuote(item, cache, fresh)?.amount, 3);
  assert.equal(trialCacheStale(item, cache, stale), true);
  assert.equal(cachedTrialQuote(item, cache, stale), null);
});
