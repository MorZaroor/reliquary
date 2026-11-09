import { contextBridge, ipcRenderer } from "electron";
import type { ReliquaryBridge } from "../core/bridge.js";
import type { AppState } from "../core/types.js";

const bridge: ReliquaryBridge = {
  getState: () => ipcRenderer.invoke("reliquary", "getState"),
  updateSettings: (patch) => ipcRenderer.invoke("reliquary", "updateSettings", patch),
  scanNow: () => ipcRenderer.invoke("reliquary", "scanNow"),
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
  listTradeLeagues: () => ipcRenderer.invoke("reliquary", "listTradeLeagues"),
  openExternal: (url) => ipcRenderer.invoke("reliquary", "openExternal", url),
  onState(listener) {
    const wrapped = (_event: unknown, state: AppState) => listener(state);
    ipcRenderer.on("reliquary:state", wrapped);
    return () => ipcRenderer.removeListener("reliquary:state", wrapped);
  },
};

contextBridge.exposeInMainWorld("reliquary", bridge);
