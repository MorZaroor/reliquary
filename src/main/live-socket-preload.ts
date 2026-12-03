import { contextBridge, ipcRenderer } from "electron";

window.addEventListener("message", (event) => {
  if (event.source !== window || !event.data || typeof event.data !== "object") return;
  const body = event.data as {
    type?: string;
    kind?: string;
    searchKey?: string;
    data?: string;
    url?: string;
    detail?: string;
  };
  if (body.type !== "reliquary-live" || typeof body.searchKey !== "string") return;
  if (body.kind === "open") {
    ipcRenderer.send("reliquary:live-socket", { type: "open", searchKey: body.searchKey, detail: body.url });
  }
  if (body.kind === "message" && typeof body.data === "string") {
    ipcRenderer.send("reliquary:live-socket", { type: "message", searchKey: body.searchKey, data: body.data });
  }
  if (body.kind === "error") {
    ipcRenderer.send("reliquary:live-socket", { type: "error", searchKey: body.searchKey, detail: body.detail ?? "WebSocket error" });
  }
});

contextBridge.exposeInMainWorld("reliquaryLiveSocket", {
  close() {
    /* trade site owns live sockets; stop is handled from main */
  },
});
