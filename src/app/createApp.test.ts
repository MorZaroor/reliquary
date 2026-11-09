import assert from "node:assert/strict";
import test from "node:test";
import { createReliquaryApp, emptyVault, type LeagueVault } from "./createApp.js";
import { fixturePricer } from "../pricing/pricer.js";
import { FixtureSource } from "../reader/fixtureSource.js";
import { DEFAULT_SETTINGS, type Settings } from "../core/types.js";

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
  assert.ok(app.getState().prices[other.priceKey]);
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
  assert.ok(app.getState().prices[orb.priceKey]);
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
