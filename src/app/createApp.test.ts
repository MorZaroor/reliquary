import assert from "node:assert/strict";
import test from "node:test";
import { createReliquaryApp, emptyVault, mergeSnapshots, type LeagueVault } from "./createApp.js";
import { fixturePricer } from "../pricing/pricer.js";
import { FixtureSource } from "../reader/fixtureSource.js";
import { withPriceKey } from "../core/fingerprint.js";
import { DEFAULT_SETTINGS, type ItemSnapshot, type PriceQuote, type Settings, type StashSnapshot, type StashTab } from "../core/types.js";
import type { StashSource } from "../reader/source.js";

function memoryPersist() {
  const files = new Map<string, LeagueVault>();
  return {
    async load(league: string) {
      return files.get(league) ?? emptyVault();
    },
    async save(league: string, vault: LeagueVault) {
      files.set(league, vault);
    },
  };
}

function settings(patch: Partial<Settings> = {}): Settings {
  return {
    ...structuredClone(DEFAULT_SETTINGS),
    ...patch,
    rateMode: "custom",
    customDelayMs: 0,
    hotkeys: { ...DEFAULT_SETTINGS.hotkeys },
  };
}

test("manual mode waits for a scan and then stores the stash", async () => {
  const league = { value: "Standard" };
  const app = createReliquaryApp({
    reader: new FixtureSource(() => league.value),
    pricer: fixturePricer(),
    persist: memoryPersist(),
    settings: settings({ scanMode: "manual" }),
  });
  await app.fixtureSetOpen(true);
  assert.equal(app.getState().snapshot, null);
  assert.equal(app.getState().stashOpen, true);
  await app.scanNow();
  assert.equal(app.getState().snapshot?.items.length, 6);
  assert.equal(app.getState().dirty, false);
});

test("a later stash edit becomes dirty until a forced scan", async () => {
  const app = createReliquaryApp({
    reader: new FixtureSource(() => "Standard"),
    pricer: fixturePricer(),
    persist: memoryPersist(),
    settings: settings({ scanMode: "manual" }),
  });
  await app.fixtureSetOpen(true);
  await app.scanNow();
  await app.fixtureAlter();
  assert.equal(app.getState().dirty, true);
  await app.scanNow();
  assert.equal(app.getState().dirty, false);
  assert.ok(app.getState().snapshot?.items.some((item) => item.instanceId === "tablet-3"));
});

test("selected tablets can be priced without touching the game", async () => {
  const app = createReliquaryApp({
    reader: new FixtureSource(() => "Standard"),
    pricer: fixturePricer(),
    persist: memoryPersist(),
    settings: settings({ scanMode: "on_open" }),
  });
  await app.fixtureSetOpen(true);
  const tablet = app.getState().snapshot?.items.find((item) => item.instanceId === "tablet-1");
  assert.ok(tablet);
  app.select([tablet.instanceId]);
  await app.enqueueSelected("trade_full");
  const quote = app.getState().prices[tablet.priceKey];
  assert.ok(quote);
  assert.equal(quote?.strategy, "trade_full");
  assert.match(app.exportVault("csv"), /Precursor Tablet/);
  const other = app.getState().snapshot?.items.find((item) => item.instanceId === "currency-ex");
  assert.ok(other);
  await app.enqueueItems([tablet.instanceId, other.instanceId], "auto");
  assert.equal(app.getState().prices[other.priceKey], undefined);
});

test("trade pricing opens sign-in and does not queue failures when it is cancelled", async () => {
  let asked = 0;
  const app = createReliquaryApp({
    reader: new FixtureSource(() => "Standard"),
    pricer: fixturePricer(),
    persist: memoryPersist(),
    settings: settings({ scanMode: "on_open" }),
    authed: false,
    ensureTradeLogin: async () => {
      asked += 1;
      return false;
    },
  });
  await app.fixtureSetOpen(true);
  const tablet = app.getState().snapshot?.items.find((item) => item.instanceId === "tablet-1");
  const orb = app.getState().snapshot?.items.find((item) => item.instanceId === "currency-ex");
  assert.ok(tablet && orb);
  app.select([tablet.instanceId]);
  await app.enqueueSelected("trade_full");
  assert.equal(asked, 1);
  assert.equal(app.getState().queue.length, 0);
  assert.equal(app.getState().prices[tablet.priceKey], undefined);
  app.select([orb.instanceId]);
  await app.enqueueSelected("ninja");
  assert.equal(asked, 1);
  assert.equal(app.getState().prices[orb.priceKey], undefined);
  await app.enqueueItems([tablet.instanceId], "trade_full");
  assert.equal(app.getState().prices[tablet.priceKey], undefined);
});

test("stop marks the running check and the ones still waiting", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const priced = fixturePricer();
  const app = createReliquaryApp({
    reader: new FixtureSource(() => "Standard"),
    pricer: {
      async price(item, request) {
        await gate;
        if (request.signal?.aborted) throw new DOMException("The price check was stopped.", "AbortError");
        return priced.price(item, request);
      },
    },
    persist: memoryPersist(),
    settings: settings({ scanMode: "on_open" }),
  });
  await app.fixtureSetOpen(true);
  const items = app.getState().snapshot?.items.slice(0, 2) ?? [];
  assert.equal(items.length, 2);
  const run = app.enqueueItems(items.map((item) => item.instanceId), "ninja");
  await new Promise((resolve) => setTimeout(resolve, 30));
  app.cancelQueue();
  assert.ok(app.getState().queue.every((job) => job.status === "stopped"));
  assert.match(app.getState().toasts.at(-1)?.text ?? "", /stopped/i);
  release();
  await run;
  assert.equal(app.getState().prices[items[0].priceKey], undefined);
  assert.ok(app.getState().queue.every((job) => job.status === "stopped"));
});

test("trade pricing runs after sign-in succeeds", async () => {
  const app = createReliquaryApp({
    reader: new FixtureSource(() => "Standard"),
    pricer: fixturePricer(),
    persist: memoryPersist(),
    settings: settings({ scanMode: "on_open" }),
    authed: false,
    ensureTradeLogin: async () => true,
  });
  await app.fixtureSetOpen(true);
  const tablet = app.getState().snapshot?.items.find((item) => item.instanceId === "tablet-1");
  assert.ok(tablet);
  app.select([tablet.instanceId]);
  await app.enqueueSelected("trade_full");
  assert.equal(app.getState().authed, true);
  assert.ok(app.getState().prices[tablet.priceKey]);
  assert.equal(app.getState().queue.some((job) => job.status === "error"), false);
});

function tab(partial: Partial<StashTab> & Pick<StashTab, "id" | "name">): StashTab {
  return { path: [], cols: 12, rows: 12, color: "#ffffff", kind: "premium", scanned: true, ...partial };
}

function item(tabId: string, tabName: string, tabPath: string[]): ItemSnapshot {
  return {
    instanceId: `${tabId}-item`,
    tabId,
    tabName,
    tabPath,
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    name: "Breach Splinter",
    baseType: "Breach Splinter",
    rarity: "Currency",
    itemClass: "StackableCurrency",
    ilvl: 0,
    stackSize: 167,
    identified: true,
    corrupted: false,
    implicits: [],
    lines: [],
    icon: "currency",
    priceKey: "splinter",
  };
}

test("economy snapshots price currency tab items without a trade search", async () => {
  const app = createReliquaryApp({
    reader: new FixtureSource(() => "Standard"),
    pricer: fixturePricer(),
    persist: memoryPersist(),
    settings: settings({ scanMode: "manual" }),
    marketSnapshots: async () => [{
      league: "Standard",
      category: "Currency",
      fetchedAt: "2026-12-20T00:00:00.000Z",
      kind: "exchange",
      currencies: {},
      items: [{
        id: "exalted",
        name: "Exalted Orb",
        icon: null,
        divine: 0.1,
        chaos: 1,
        volume: 4,
        change: null,
        trend: [],
        pair: null,
        pairRate: null,
      }],
    }],
  });
  await app.fixtureSetOpen(true);
  await app.scanNow();
  const orb = app.getState().snapshot?.items.find((item) => item.instanceId === "currency-ex");
  assert.ok(orb);
  assert.equal(app.getState().prices[orb.priceKey]?.source, "ninja");
  await app.enqueueItems([orb.instanceId], "ninja");
  assert.equal(app.getState().queue.some((job) => job.instanceId === orb.instanceId && job.status === "waiting"), false);
});

test("league Currency rates are loaded for divine price display", async () => {
  const app = createReliquaryApp({
    reader: new FixtureSource(() => "Standard"),
    pricer: fixturePricer(),
    persist: memoryPersist(),
    settings: settings({ scanMode: "manual" }),
    marketSnapshots: async () => [{
      league: "Standard",
      category: "Currency",
      fetchedAt: "2026-12-20T00:00:00.000Z",
      kind: "exchange",
      currencies: {},
      items: [],
      rates: { exalted: 353.9, chaos: 19.81 },
    }],
  });
  await app.fixtureSetOpen(true);
  await app.scanNow();
  assert.deepEqual(app.getState().currencyRates, { exaltedPerDivine: 353.9, chaosPerDivine: 19.81 });
  await app.updateSettings({ priceCurrency: "exalted" });
  assert.equal(app.getState().settings.priceCurrency, "exalted");
  assert.deepEqual(app.getState().currencyRates, { exaltedPerDivine: 353.9, chaosPerDivine: 19.81 });
});

test("a stash list refresh keeps fragment pages that were already read", () => {
  const indexTabs = Array.from({ length: 8 }, (_, index) => tab({ id: `tab-${index}`, name: index === 5 ? "Frags/Tablets" : `Tab ${index}`, kind: index === 5 ? "special" : "premium" }));
  const page = tab({ id: "tab-14", name: "Fragments", path: ["Frags/Tablets", "Fragments"], cols: 18, rows: 6, kind: "page" });
  const previous: StashSnapshot = {
    id: "scan-1",
    league: "Standard",
    capturedAt: "2026-12-21T16:24:18.291Z",
    tabs: [...indexTabs, page],
    items: [item("tab-14", "Fragments", ["Frags/Tablets", "Fragments"])],
  };
  const incoming: StashSnapshot = {
    ...previous,
    id: "index-2",
    tabs: indexTabs.map((entry) => ({ ...entry, scanned: false })),
    items: [],
  };
  const merged = mergeSnapshots(previous, incoming);
  assert.equal(merged.tabs.some((entry) => entry.id === "tab-14" && entry.name === "Fragments"), true);
  assert.equal(merged.items.some((entry) => entry.stackSize === 167 && entry.tabId === "tab-14"), true);
});

test("a folder refresh drops items that were stored on the folder itself", () => {
  const indexTabs = Array.from({ length: 8 }, (_, index) => tab({ id: `tab-${index}`, name: index === 0 ? "Gems" : `Tab ${index}`, kind: index === 0 ? "premium" : "premium" }));
  const previous: StashSnapshot = {
    id: "scan-1",
    league: "Standard",
    capturedAt: "2026-12-21T16:24:18.291Z",
    tabs: indexTabs,
    items: [item("tab-0", "Gems", [])],
  };
  const incoming: StashSnapshot = {
    ...previous,
    id: "index-2",
    tabs: [
      tab({ id: "tab-0", name: "Gems", kind: "folder", scanned: false }),
      tab({ id: "tab-8", name: "13", path: ["Gems"], kind: "normal", scanned: false }),
      ...indexTabs.slice(1).map((entry) => ({ ...entry, scanned: false })),
    ],
    items: [],
  };
  const merged = mergeSnapshots(previous, incoming);
  assert.equal(merged.tabs.find((entry) => entry.name === "Gems")?.kind, "folder");
  assert.equal(merged.tabs.find((entry) => entry.name === "Gems")?.scanned, false);
  assert.equal(merged.items.some((entry) => entry.tabName === "Gems"), false);
  assert.equal(merged.tabs.some((entry) => entry.name === "13" && entry.path[0] === "Gems"), true);
});

function trialItem(partial: Partial<ItemSnapshot> & Pick<ItemSnapshot, "instanceId" | "name" | "baseType">): ItemSnapshot {
  return withPriceKey({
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
    areaLevel: 75,
    trials: 4,
    ...partial,
  });
}

function trialSnapshot(items: ItemSnapshot[], tabName = "Dump"): StashSnapshot {
  return {
    id: "trial-scan",
    league: "Standard",
    capturedAt: "2026-12-20T00:00:00.000Z",
    tabs: [{ id: "dump", name: tabName, path: [], cols: 12, rows: 12, color: "#ffffff", kind: "premium", scanned: true }],
    items,
  };
}

function countingPricer() {
  const priced: string[] = [];
  return {
    priced,
    pricer: {
      async price(item: ItemSnapshot): Promise<PriceQuote> {
        priced.push(item.instanceId);
        return {
          priceKey: item.priceKey,
          source: "fixture",
          strategy: "trade_simple",
          amount: 7,
          currency: "exalted",
          unitAmount: 7,
          divine: null,
          exalted: 7,
          chaos: 112,
          confidence: "low",
          listingCount: 1,
          linesUsed: [],
          linesSkipped: [],
          pricedAt: "2026-12-20T00:00:00.000Z",
          note: "trial",
        };
      },
    },
  };
}

test("a second identical Djinn Barya reuses the saved price instead of searching again", async () => {
  const first = trialItem({ instanceId: "barya-1", name: "Djinn Barya", baseType: "Djinn Barya" });
  const second = trialItem({ instanceId: "barya-2", name: "Djinn Barya", baseType: "Djinn Barya", x: 1 });
  const reader: StashSource = {
    mode: "linux",
    async poll() {
      return { state: "open", snapshot: trialSnapshot([first, second]) };
    },
  };
  const { priced, pricer } = countingPricer();
  const persist = memoryPersist();
  const app = createReliquaryApp({
    reader,
    pricer,
    persist,
    settings: settings({ scanMode: "manual" }),
    now: () => Date.parse("2026-12-20T01:00:00.000Z"),
  });
  await app.scanNow();
  await app.enqueueItems([first.instanceId, second.instanceId], "trade_simple");
  assert.deepEqual(priced, ["barya-1"]);
  const vault = app.getState();
  const scannedFirst = vault.snapshot?.items.find((item) => item.instanceId === "barya-1");
  const scannedSecond = vault.snapshot?.items.find((item) => item.instanceId === "barya-2");
  assert.ok(scannedFirst && scannedSecond);
  assert.equal(vault.prices[scannedFirst.priceKey]?.amount, 7);
  assert.equal(vault.prices[scannedSecond.priceKey]?.amount, 7);
  const saved = await persist.load("Standard");
  assert.equal(Object.keys(saved.trialPrices ?? {}).length, 1);

  const later = countingPricer();
  const reused = createReliquaryApp({
    reader,
    pricer: later.pricer,
    persist,
    settings: settings({ scanMode: "manual" }),
    now: () => Date.parse("2026-12-21T01:00:00.000Z"),
  });
  reused.start();
  for (let i = 0; i < 50 && !reused.getState().lastScanAt; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await reused.scanNow();
  const again = reused.getState().snapshot?.items.find((item) => item.instanceId === "barya-2");
  assert.ok(again);
  await reused.enqueueItems([again.instanceId], "trade_simple");
  assert.deepEqual(later.priced, []);
  assert.equal(reused.getState().prices[again.priceKey]?.amount, 7);
  reused.stop();
});

test("Djinn Baryas with a different Area Level or trial count are priced separately", async () => {
  const first = trialItem({ instanceId: "barya-1", name: "Djinn Barya", baseType: "Djinn Barya" });
  const otherArea = trialItem({ instanceId: "barya-2", name: "Djinn Barya", baseType: "Djinn Barya", areaLevel: 60, trials: 3, x: 1 });
  const reader: StashSource = {
    mode: "linux",
    async poll() {
      return { state: "open", snapshot: trialSnapshot([first, otherArea]) };
    },
  };
  const { priced, pricer } = countingPricer();
  const app = createReliquaryApp({
    reader,
    pricer,
    persist: memoryPersist(),
    settings: settings({ scanMode: "manual" }),
    now: () => Date.parse("2026-12-20T01:00:00.000Z"),
  });
  await app.scanNow();
  await app.enqueueItems([first.instanceId, otherArea.instanceId], "trade_simple");
  assert.deepEqual(priced, ["barya-1", "barya-2"]);
});

test("in-progress Test of Strength Baryas are not given a shared trial price", async () => {
  const first = trialItem({ instanceId: "run-1", name: "Test of Strength Barya", baseType: "Test of Strength Barya", trials: 1 });
  const second = trialItem({ instanceId: "run-2", name: "Test of Strength Barya", baseType: "Test of Strength Barya", trials: 1, x: 1 });
  const reader: StashSource = {
    mode: "linux",
    async poll() {
      return { state: "open", snapshot: trialSnapshot([first, second]) };
    },
  };
  const { priced, pricer } = countingPricer();
  const app = createReliquaryApp({
    reader,
    pricer,
    persist: memoryPersist(),
    settings: settings({ scanMode: "manual" }),
  });
  await app.scanNow();
  await app.enqueueItems([first.instanceId, second.instanceId], "trade_simple");
  assert.deepEqual(priced, ["run-1", "run-2"]);
});

test("inventory Djinn Baryas reuse a vault trial price", async () => {
  const vaultItem = trialItem({ instanceId: "barya-1", name: "Djinn Barya", baseType: "Djinn Barya" });
  const bagItem = trialItem({
    instanceId: "bag-1",
    name: "Djinn Barya",
    baseType: "Djinn Barya",
    tabId: "inv-main",
    tabName: "Inventory",
  });
  const reader: StashSource = {
    mode: "linux",
    async poll() {
      return { state: "open", snapshot: trialSnapshot([vaultItem]) };
    },
    async pollInventory() {
      return {
        state: "inventory",
        stashUiOpen: false,
        inMap: true,
        snapshot: trialSnapshot([bagItem], "Inventory"),
      };
    },
  };
  const { priced, pricer } = countingPricer();
  const app = createReliquaryApp({
    reader,
    pricer,
    persist: memoryPersist(),
    settings: settings({ scanMode: "manual", inventoryWatch: "auto_map" }),
    now: () => Date.parse("2026-12-20T01:00:00.000Z"),
  });
  await app.scanNow();
  await app.enqueueItems([vaultItem.instanceId], "trade_simple");
  assert.deepEqual(priced, ["barya-1"]);
  await app.forceInventoryCheck();
  await app.priceInventoryItem("bag-1");
  assert.deepEqual(priced, ["barya-1"]);
  const bag = app.getState().inventory.snapshot?.items.find((item) => item.instanceId === "bag-1");
  assert.ok(bag);
  assert.equal(app.getState().prices[bag.priceKey]?.amount, 7);
});

test("retained fragment pages do not reuse stash tab ids after the list grows", () => {
  const firstIndex = Array.from({ length: 8 }, (_, index) => tab({
    id: `tab-${index}`,
    name: index === 5 ? "Frags/Tablets" : index === 3 ? "Uniques" : index === 4 ? "Gems" : `Tab ${index}`,
    kind: index === 5 ? "special" : "premium",
  }));
  const pages = [
    tab({ id: "tab-8", name: "Fragments", path: ["Frags/Tablets", "Fragments"], cols: 18, rows: 6, kind: "page" }),
    tab({ id: "tab-9", name: "Irradiated", path: ["Frags/Tablets", "Tablets"], kind: "page" }),
  ];
  const previous: StashSnapshot = {
    id: "scan-1",
    league: "Standard",
    capturedAt: "2026-12-21T16:24:18.291Z",
    tabs: [...firstIndex, ...pages],
    items: [
      { ...item("tab-8", "Fragments", ["Frags/Tablets", "Fragments"]), instanceId: "frag-1" },
      { ...item("tab-9", "Irradiated", ["Frags/Tablets", "Tablets"]), instanceId: "tablet-1", name: "Irradiated Tablet", baseType: "Irradiated Tablet", itemClass: "Tablet", icon: "tablet" },
    ],
  };
  const grown = Array.from({ length: 14 }, (_, index) => tab({
    id: `tab-${index}`,
    name: index === 5 ? "Frags/Tablets" : index === 3 ? "Uniques" : index === 4 || index === 13 ? "Gems" : index === 8 ? "Accessories" : index === 9 ? "Essences&Currency" : `Tab ${index}`,
    kind: index === 5 ? "special" : "premium",
    scanned: index === 3 || index === 4 || index === 8 || index === 9,
  }));
  const incoming: StashSnapshot = {
    id: "scan-2",
    league: "Standard",
    capturedAt: "2026-12-22T16:24:18.291Z",
    tabs: grown,
    items: [
      { ...item("tab-3", "Uniques", []), instanceId: "unique-1", name: "Headhunter", baseType: "Leather Belt", rarity: "Unique", icon: "unique" },
      { ...item("tab-4", "Gems", []), instanceId: "gem-1", name: "Spark", baseType: "Spark", itemClass: "Gem", icon: "gem" },
      { ...item("tab-8", "Accessories", []), instanceId: "ring-1", name: "Gold Ring", baseType: "Gold Ring" },
      { ...item("tab-9", "Essences&Currency", []), instanceId: "essence-1", name: "Essence of Greed", baseType: "Essence of Greed" },
    ],
  };
  const merged = mergeSnapshots(previous, incoming);
  const ids = merged.tabs.map((entry) => entry.id);
  assert.equal(new Set(ids).size, ids.length);
  const fragmentPages = merged.tabs.filter((entry) => entry.kind === "page" && entry.path[0] === "Frags/Tablets");
  const fragmentIds = new Set(fragmentPages.map((entry) => entry.id));
  assert.equal(fragmentIds.has("tab-8"), false);
  assert.equal(fragmentIds.has("tab-9"), false);
  assert.equal(merged.items.find((entry) => entry.instanceId === "frag-1")?.tabId, fragmentPages.find((entry) => entry.name === "Fragments")?.id);
  assert.equal(merged.items.find((entry) => entry.instanceId === "gem-1")?.tabId, "tab-4");
  assert.equal(merged.items.find((entry) => entry.instanceId === "unique-1")?.tabId, "tab-3");
  const leaked = merged.items.filter((entry) => fragmentIds.has(entry.tabId) && entry.tabPath[0] !== "Frags/Tablets");
  assert.deepEqual(leaked, []);
});
