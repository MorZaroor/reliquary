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
    async listTradeLeagues() {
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
