import assert from "node:assert/strict";
import test from "node:test";
import { ECONOMY_CATEGORIES, type EconomyRefreshStep } from "../core/economy.js";
import {
  getEconomyRefreshAllState,
  resetEconomyRefreshAllForTests,
  startEconomyRefreshAll,
  subscribeEconomyRefreshAll,
  syncEconomyRefreshProgress,
  watchEconomyRefreshAll,
} from "./economyRefresh.js";

type Listener = (step: EconomyRefreshStep) => void;

function installBridge(options: {
  refreshAllEconomy: (league: string) => Promise<number>;
  readEconomyRefreshProgress?: () => Promise<{ running: boolean; step: EconomyRefreshStep | null }>;
}) {
  const listeners = new Set<Listener>();
  const reliquary = {
    refreshAllEconomy: options.refreshAllEconomy,
    readEconomyRefreshProgress: options.readEconomyRefreshProgress ?? (async () => ({ running: false, step: null })),
    onEconomyRefresh(listener: Listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  (globalThis as { window?: { reliquary: typeof reliquary } }).window = { reliquary };
  return {
    emit(step: EconomyRefreshStep) {
      for (const listener of listeners) listener(step);
    },
  };
}

test("refresh all progress stays available after the Economy page unmounts", async () => {
  resetEconomyRefreshAllForTests();
  let release: (() => void) | undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fake = installBridge({
    refreshAllEconomy: async () => {
      await held;
      return 2;
    },
  });
  watchEconomyRefreshAll();
  const seen: string[] = [];
  const stopPage = subscribeEconomyRefreshAll(() => {
    seen.push(getEconomyRefreshAllState().label ?? "idle");
  });

  const refresh = startEconomyRefreshAll("Forbidden Rites");
  assert.equal(getEconomyRefreshAllState().running, true);
  assert.equal(getEconomyRefreshAllState().label, `1/${ECONOMY_CATEGORIES.length}`);

  fake.emit({
    league: "Forbidden Rites",
    category: "Currency",
    label: "Currency",
    index: 0,
    total: 24,
    snapshot: null,
  });
  assert.equal(getEconomyRefreshAllState().label, "Currency 1/24");

  stopPage();
  fake.emit({
    league: "Forbidden Rites",
    category: "Fragments",
    label: "Fragments",
    index: 1,
    total: 24,
    snapshot: null,
  });
  assert.equal(getEconomyRefreshAllState().running, true);
  assert.equal(getEconomyRefreshAllState().label, "Fragments 2/24");

  const returned = getEconomyRefreshAllState();
  assert.equal(returned.running, true);
  assert.equal(returned.label, "Fragments 2/24");

  release?.();
  await refresh;
  assert.equal(getEconomyRefreshAllState().running, false);
  assert.equal(getEconomyRefreshAllState().label, null);
  resetEconomyRefreshAllForTests();
});

test("returning to Economy restores progress from the refresh that kept running", async () => {
  resetEconomyRefreshAllForTests();
  installBridge({
    refreshAllEconomy: async () => 0,
    readEconomyRefreshProgress: async () => ({
      running: true,
      step: {
        league: "Forbidden Rites",
        category: "Essences",
        label: "Essences",
        index: 5,
        total: 24,
        snapshot: null,
      },
    }),
  });

  syncEconomyRefreshProgress({
    running: true,
    step: {
      league: "Forbidden Rites",
      category: "Essences",
      label: "Essences",
      index: 5,
      total: 24,
      snapshot: null,
    },
  });
  assert.equal(getEconomyRefreshAllState().running, true);
  assert.equal(getEconomyRefreshAllState().label, "Essences 6/24");

  syncEconomyRefreshProgress({ running: false, step: null });
  assert.equal(getEconomyRefreshAllState().running, false);
  assert.equal(getEconomyRefreshAllState().label, null);
  resetEconomyRefreshAllForTests();
});
