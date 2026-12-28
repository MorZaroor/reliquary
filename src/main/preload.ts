import { contextBridge, ipcRenderer } from "electron";
import type { ReliquaryBridge } from "../core/bridge.js";
import type { EconomyRefreshStep } from "../core/economy.js";
import type { AppState, LiveHit, LiveStatus } from "../core/types.js";

const bridge: ReliquaryBridge = {
  getState: () => ipcRenderer.invoke("reliquary", "getState"),
  updateSettings: (patch) => ipcRenderer.invoke("reliquary", "updateSettings", patch),
  scanNow: () => ipcRenderer.invoke("reliquary", "scanNow"),
  forceInventoryCheck: () => ipcRenderer.invoke("reliquary", "forceInventoryCheck"),
  priceInventory: (mode) => ipcRenderer.invoke("reliquary", "priceInventory", mode),
  priceInventoryItem: (instanceId) => ipcRenderer.invoke("reliquary", "priceInventoryItem", instanceId),
  refreshKnownUniques: () => ipcRenderer.invoke("reliquary", "refreshKnownUniques"),
  select: (ids, mode) => ipcRenderer.invoke("reliquary", "select", { ids, mode }),
  enqueueSelected: (strategy) => ipcRenderer.invoke("reliquary", "enqueueSelected", strategy),
  enqueueItems: (ids, strategy) => ipcRenderer.invoke("reliquary", "enqueueItems", { ids, strategy }),
  cancelQueue: () => ipcRenderer.invoke("reliquary", "cancelQueue"),
  dismissToast: (id) => ipcRenderer.invoke("reliquary", "dismissToast", id),
  setSample: (on) => ipcRenderer.invoke("reliquary", "setSample", on),
  fixtureSetOpen: (open) => ipcRenderer.invoke("reliquary", "fixtureSetOpen", open),
  fixtureAlter: () => ipcRenderer.invoke("reliquary", "fixtureAlter"),
  login: () => ipcRenderer.invoke("reliquary", "login"),
  logout: () => ipcRenderer.invoke("reliquary", "logout"),
  exportVault: (format) => ipcRenderer.invoke("reliquary", "exportVault", format),
  listTradeLeagues: (refresh) => ipcRenderer.invoke("reliquary", "listTradeLeagues", refresh),
  openExternal: (url) => ipcRenderer.invoke("reliquary", "openExternal", url),
  openItemTrade: (item) => ipcRenderer.invoke("reliquary", "openItemTrade", item),
  startLiveWatch: () => ipcRenderer.invoke("reliquary", "startLiveWatch"),
  stopLiveWatch: () => ipcRenderer.invoke("reliquary", "stopLiveWatch"),
  clearLiveHits: (searchId) => ipcRenderer.invoke("reliquary", "clearLiveHits", searchId),
  forceFetchLive: (searchId, listingId) => ipcRenderer.invoke("reliquary", "forceFetchLive", { searchId, listingId }),
  travelToHideout: (token) => ipcRenderer.invoke("reliquary", "travelToHideout", token),
  refreshTradeChallenge: () => ipcRenderer.invoke("reliquary", "refreshTradeChallenge"),
  focusTradeChallenge: () => ipcRenderer.invoke("reliquary", "focusTradeChallenge"),
  completeTradeChallenge: () => ipcRenderer.invoke("reliquary", "completeTradeChallenge"),
  readGuide: (id) => ipcRenderer.invoke("reliquary", "readGuide", id),
  readPassiveTree: () => ipcRenderer.invoke("reliquary", "readPassiveTree"),
  readAtlasTree: () => ipcRenderer.invoke("reliquary", "readAtlasTree"),
  readClassBackdrop: (className) => ipcRenderer.invoke("reliquary", "readClassBackdrop", className),
  readGroupRing: () => ipcRenderer.invoke("reliquary", "readGroupRing"),
  readEconomy: (league, category) => ipcRenderer.invoke("reliquary", "readEconomy", { league, category }),
  readAllEconomy: (league) => ipcRenderer.invoke("reliquary", "readAllEconomy", league),
  readEconomyCategories: (league) => ipcRenderer.invoke("reliquary", "readEconomyCategories", league),
  refreshEconomy: (league, category) => ipcRenderer.invoke("reliquary", "refreshEconomy", { league, category }),
  refreshAllEconomy: (league) => ipcRenderer.invoke("reliquary", "refreshAllEconomy", { league }),
  readEconomyRefreshProgress: () => ipcRenderer.invoke("reliquary", "readEconomyRefreshProgress"),
  readGuideDiff: (id) => ipcRenderer.invoke("reliquary", "readGuideDiff", id),
  readEconomyItems: () => ipcRenderer.invoke("reliquary", "readEconomyItems"),
  fetchGuide: (id, url) => ipcRenderer.invoke("reliquary", "fetchGuide", { id, url }),
  deleteGuide: (id) => ipcRenderer.invoke("reliquary", "deleteGuide", id),
  saveGuideBuild: (id, variantId) => ipcRenderer.invoke("reliquary", "saveGuideBuild", { id, variantId }),
  onState(listener) {
    const wrapped = (_event: unknown, state: AppState) => listener(state);
    ipcRenderer.on("reliquary:state", wrapped);
    return () => ipcRenderer.removeListener("reliquary:state", wrapped);
  },
  onLive(listener) {
    const wrapped = (_event: unknown, event: { type: "hit"; hit: LiveHit } | { type: "status"; status: LiveStatus }) => listener(event);
    ipcRenderer.on("reliquary:live", wrapped);
    return () => ipcRenderer.removeListener("reliquary:live", wrapped);
  },
  onEconomyRefresh(listener) {
    const wrapped = (_event: unknown, step: EconomyRefreshStep) => listener(step);
    ipcRenderer.on("reliquary:economy", wrapped);
    return () => ipcRenderer.removeListener("reliquary:economy", wrapped);
  },
};

contextBridge.exposeInMainWorld("reliquary", bridge);
