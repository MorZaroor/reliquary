import assert from "node:assert/strict";
import test from "node:test";
import { createReliquaryApp, emptyVault, mergeSnapshots, type LeagueVault } from "./createApp.js";
import { fixturePricer } from "../pricing/pricer.js";
import { FixtureSource } from "../reader/fixtureSource.js";
import { DEFAULT_SETTINGS, type ItemSnapshot, type Settings, type StashSnapshot, type StashTab } from "../core/types.js";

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
