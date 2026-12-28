import { createReliquaryApp, emptyVault, type LeagueVault, type ReliquaryApp } from "../app/createApp.js";
import type { ReliquaryBridge } from "../core/bridge.js";
import type { AppState, Settings } from "../core/types.js";
import { tradeLeagueNames } from "../pricing/leagues.js";
import { fixturePricer } from "../pricing/pricer.js";
import { FixtureSource } from "../reader/fixtureSource.js";

function browserPersist() {
  const memory = new Map<string, LeagueVault>();
  return {
    async load(league: string) {
      const local = window.localStorage.getItem(`reliquary:${league}`);
      if (local) return JSON.parse(local) as LeagueVault;
      return memory.get(league) ?? emptyVault();
    },
    async save(league: string, vault: LeagueVault) {
      memory.set(league, vault);
      window.localStorage.setItem(`reliquary:${league}`, JSON.stringify(vault));
    },
  };
}

function wrap(app: ReliquaryApp): ReliquaryBridge {
  const state = () => Promise.resolve(app.getState());
  return {
    getState: state,
    async updateSettings(patch) {
      await app.updateSettings(patch);
      return app.getState();
    },
    async scanNow() {
      await app.scanNow();
      return app.getState();
    },
    async forceInventoryCheck() {
      await app.forceInventoryCheck();
      return app.getState();
    },
    async priceInventory(mode) {
      await app.priceInventory(mode);
      return app.getState();
    },
    async priceInventoryItem(instanceId) {
      await app.priceInventoryItem(instanceId);
      return app.getState();
    },
    async refreshKnownUniques() {
      await app.refreshKnownUniques();
      return app.getState();
    },
    async select(ids, mode) {
      app.select(ids, mode);
      return app.getState();
    },
    async enqueueSelected(strategy) {
      await app.enqueueSelected(strategy);
      return app.getState();
    },
    async enqueueItems(ids, strategy) {
      await app.enqueueItems(ids, strategy);
      return app.getState();
    },
    async cancelQueue() {
      app.cancelQueue();
      return app.getState();
    },
    async dismissToast(id) {
      app.dismissToast(id);
      return app.getState();
    },
    async setSample(on) {
      await app.setSample(on);
      return app.getState();
    },
    async fixtureSetOpen(open) {
      await app.fixtureSetOpen(open);
      return app.getState();
    },
    async fixtureAlter() {
      await app.fixtureAlter();
      return app.getState();
    },
    async login() {
      app.setAuthed(true);
      app.setKeyringAvailable(false);
      return app.getState();
    },
    async logout() {
      app.setAuthed(false);
      return app.getState();
    },
    async exportVault(format) {
      return app.exportVault(format);
    },
    async openExternal(url) {
      window.open(url, "_blank", "noopener");
    },
    async openItemTrade(item) {
      const [{ buildTradeQuery }, { tradeQueryUrl }, { resolveStrategy }, { loadTradeStats }] = await Promise.all([
        import("../pricing/match.js"),
        import("../pricing/link.js"),
        import("../core/strategy.js"),
        import("../pricing/live.js"),
      ]);
      let stats: Awaited<ReturnType<typeof loadTradeStats>> = [];
      try {
        stats = await loadTradeStats();
      } catch {
        stats = [];
      }
      const current = app.getState();
      const mode = resolveStrategy(item, current.settings.defaultStrategy) === "trade_full" ? "full" : "simple";
      window.open(await tradeQueryUrl(current.settings.league, buildTradeQuery(item, stats, mode).query), "_blank", "noopener");
    },
    async startLiveWatch() {
      throw new Error("Live search runs in the Reliquary window.");
    },
    async stopLiveWatch() {
      return;
    },
    async clearLiveHits() {
      return;
    },
    async forceFetchLive() {
      throw new Error("Live search runs in the Reliquary window.");
    },
    async travelToHideout() {
      throw new Error("Hideout travel runs in the Reliquary window.");
    },
    async refreshTradeChallenge() {
      return;
    },
    async focusTradeChallenge() {
      return;
    },
    async completeTradeChallenge() {
      return false;
    },
    async readGuide() {
      return null;
    },
    async readPassiveTree() {
      throw new Error("The passive tree loads in the Reliquary window.");
    },
    async readAtlasTree() {
      throw new Error("The atlas tree loads in the Reliquary window.");
    },
    async readClassBackdrop() {
      return null;
    },
    async readGroupRing() {
      return null;
    },
    async readEconomy() {
      throw new Error("Economy prices load in the Reliquary window.");
    },
    async readAllEconomy() {
      return [];
    },
    async readEconomyCategories() {
      const { ECONOMY_CATEGORIES } = await import("../core/economy.js");
      return ECONOMY_CATEGORIES;
    },
    async refreshEconomy() {
      throw new Error("Economy prices load in the Reliquary window.");
    },
    async refreshAllEconomy() {
      throw new Error("Economy prices load in the Reliquary window.");
    },
    async readEconomyRefreshProgress() {
      return { running: false, step: null };
    },
    async readGuideDiff() {
      return null;
    },
    async readEconomyItems() {
      return {};
    },
    async fetchGuide() {
      throw new Error("Saving a guide runs in the Reliquary window.");
    },
    async deleteGuide() {
      return;
    },
    async saveGuideBuild() {
      throw new Error("Saving a build into the game runs in the Reliquary window.");
    },
    onLive() {
      return () => undefined;
    },
    onEconomyRefresh() {
      return () => undefined;
    },
    async listTradeLeagues(_refresh?: boolean) {
      const response = await fetch("https://www.pathofexile.com/api/trade2/data/leagues", {
        headers: { Accept: "application/json" },
      });
      if (!response.ok) throw new Error("Could not load the trade league list.");
      const names = tradeLeagueNames(await response.json());
      if (!names.length) throw new Error("Could not load the trade league list.");
      return names;
    },
    onState(listener) {
      return app.subscribe(listener);
    },
  };
}

export function browserBridge(): ReliquaryBridge {
  const saved = window.localStorage.getItem("reliquary:settings");
  const settings = saved ? (JSON.parse(saved) as Settings) : undefined;
  const appRef: { current?: ReliquaryApp } = {};
  const app = createReliquaryApp({
    reader: new FixtureSource(() => appRef.current?.getState().settings.league ?? settings?.league ?? "Standard"),
    pricer: fixturePricer(400),
    persist: browserPersist(),
    settings,
    saveSettings: async (next) => window.localStorage.setItem("reliquary:settings", JSON.stringify(next)),
  });
  appRef.current = app;
  app.setKeyringAvailable(false);
  app.start();
  return wrap(app);
}

declare global {
  interface Window {
    reliquary?: ReliquaryBridge;
  }
}

let singleton: ReliquaryBridge | null = null;
export function bridge(): ReliquaryBridge {
  if (window.reliquary) return window.reliquary;
  singleton ??= browserBridge();
  return singleton;
}
