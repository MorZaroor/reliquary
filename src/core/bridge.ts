import type { AppState, Settings, Strategy } from "./types.js";

export interface ReliquaryBridge {
  getState(): Promise<AppState>;
  updateSettings(patch: Partial<Settings>): Promise<AppState>;
  scanNow(): Promise<AppState>;
  select(ids: string[], mode?: "replace" | "toggle"): Promise<AppState>;
  enqueueSelected(strategy?: Strategy): Promise<AppState>;
  enqueueItems(ids: string[], strategy?: Strategy): Promise<AppState>;
  cancelQueue(): Promise<AppState>;
  dismissToast(id: string): Promise<AppState>;
  setSample(on: boolean): Promise<AppState>;
  fixtureSetOpen(open: boolean): Promise<AppState>;
  fixtureAlter(): Promise<AppState>;
  login(): Promise<AppState>;
  logout(): Promise<AppState>;
  exportVault(format: "json" | "csv"): Promise<string>;
  listTradeLeagues(): Promise<string[]>;
  openExternal(url: string): Promise<void>;
  onState(listener: (state: AppState) => void): () => void;
}
