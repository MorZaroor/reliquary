import { BrowserWindow } from "electron";
import { tradeSessionPartition } from "./tradeSessionPartition.js";

const LIVE_SOCKET = /\/api\/trade2?\/live\//i;

function parseJar(jar: string): Array<{ name: string; value: string }> {
  return jar
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const index = part.indexOf("=");
      if (index <= 0) return null;
      return { name: part.slice(0, index).trim(), value: part.slice(index + 1).trim() };
    })
    .filter((row): row is { name: string; value: string } => row != null);
}

export async function syncTradeCookies(jar: string): Promise<void> {
  const sess = tradeSessionPartition();
  for (const { name, value } of parseJar(jar)) {
    try {
      await sess.cookies.set({
        url: "https://www.pathofexile.com",
        name,
        value,
        domain: ".pathofexile.com",
        path: "/",
        secure: true,
        httpOnly: name === "POESESSID",
        sameSite: "lax",
      });
    } catch {
      // Skip invalid cookie rows.
    }
  }
}

interface LiveChannel {
  connected: boolean;
  failure: string | null;
  socketSearchId: string;
  onOpen: (searchId: string) => void;
  onMessage: (data: string) => void;
  onError: (detail: string) => void;
  onClose: (code: number) => void;
}

interface LivePumpRow {
  key: string;
  open: boolean;
  error: string;
  closed: number | null;
  frames: string[];
}

let liveWindow: BrowserWindow | null = null;
let watchGeneration = 0;
let pumpTimer: ReturnType<typeof setInterval> | null = null;
let pumping = false;
let debuggerAttached = false;
const searchChannels = new Map<string, LiveChannel>();
const requestSearch = new Map<string, string>();

function searchIdFromSocket(url: string): string {
  try {
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    return decodeURIComponent(parts.at(-1) ?? "");
  } catch {
    return "";
  }
}

function markOpen(channel: LiveChannel): void {
  if (channel.connected) return;
  channel.connected = true;
  channel.onOpen(channel.socketSearchId);
}

function channelKeyForSocket(url: string): string | undefined {
  const id = searchIdFromSocket(url);
  const exact = [...searchChannels.entries()].find(([, channel]) => channel.socketSearchId === id);
  if (exact) return exact[0];
  const contained = [...searchChannels.entries()].find(([, channel]) => channel.socketSearchId && url.includes(channel.socketSearchId));
  if (contained) return contained[0];
  if (searchChannels.size === 1) return [...searchChannels.keys()][0];
  return undefined;
}

function frameText(payload: unknown, opcode?: number): string {
  if (typeof payload !== "string" || !payload) return "";
  const trimmed = payload.trim();
  if (opcode === 1 || trimmed.startsWith("{") || trimmed.startsWith("[") || /^\d/.test(trimmed)) return payload;
  try {
    const decoded = Buffer.from(payload, "base64").toString("utf8");
    if (decoded.includes("{") || decoded.includes("[")) return decoded;
  } catch {
    // Keep the original payload.
  }
  return payload;
}

function onDebuggerMessage(_event: unknown, method: string, params: Record<string, unknown>): void {
  if (method === "Network.webSocketCreated") {
    const url = String(params.url ?? "");
    if (!LIVE_SOCKET.test(url)) return;
    const searchKey = channelKeyForSocket(url);
    if (!searchKey) return;
    const requestId = String(params.requestId ?? "");
    requestSearch.set(requestId, searchKey);
    const channel = searchChannels.get(searchKey);
    if (channel && !channel.socketSearchId) channel.socketSearchId = searchIdFromSocket(url);
    return;
  }
  if (method === "Network.webSocketHandshakeResponseReceived") {
    const channel = searchChannels.get(requestSearch.get(String(params.requestId ?? "")) ?? "");
    const response = params.response as { status?: number } | undefined;
    if (!channel) return;
    if (response?.status === 101) markOpen(channel);
    else if (response?.status === 401 || response?.status === 403) {
      channel.failure = "Trade sign-in expired. Sign in under Settings, then Watch again.";
    }
    return;
  }
  if (method === "Network.webSocketFrameReceived") {
    const channel = searchChannels.get(requestSearch.get(String(params.requestId ?? "")) ?? "");
    const response = params.response as { opcode?: number; payloadData?: unknown } | undefined;
    const data = frameText(response?.payloadData, response?.opcode);
    if (!channel || !data) return;
    markOpen(channel);
    channel.onMessage(data);
    return;
  }
  if (method === "Network.webSocketFrameError") {
    const searchKey = requestSearch.get(String(params.requestId ?? "")) ?? [...searchChannels.keys()].at(-1);
    const channel = searchKey ? searchChannels.get(searchKey) : undefined;
    const detail = String(params.errorMessage ?? "The live search connection failed.");
    if (!channel) return;
    channel.failure = /auth/i.test(detail)
      ? "Trade sign-in expired. Sign in under Settings, then Watch again."
      : detail;
    if (channel.connected) channel.onError(channel.failure);
    return;
  }
  if (method === "Network.webSocketClosed") {
    const requestId = String(params.requestId ?? "");
    const channel = searchChannels.get(requestSearch.get(requestId) ?? "");
    requestSearch.delete(requestId);
    if (channel?.connected) channel.onClose(0);
  }
}

async function attachLiveDebugger(windowRef: BrowserWindow): Promise<void> {
  if (debuggerAttached) return;
  const dbg = windowRef.webContents.debugger;
  if (!dbg.isAttached()) {
    dbg.attach("1.3");
    dbg.on("message", onDebuggerMessage);
  }
  await Promise.race([
    dbg.sendCommand("Network.enable"),
    new Promise((_, reject) => setTimeout(() => reject(new Error("Could not watch the trade socket.")), 5000)),
  ]);
  debuggerAttached = true;
}

function startLivePump(windowRef: BrowserWindow): void {
  if (pumpTimer) return;
  pumpTimer = setInterval(() => {
    void drainLiveFrames(windowRef);
  }, 200);
}

async function drainLiveFrames(windowRef: BrowserWindow): Promise<void> {
  if (pumping || windowRef.isDestroyed()) return;
  pumping = true;
  try {
    const rows = await windowRef.webContents.executeJavaScript(`(() => {
      const state = window.__reliquaryLiveState || {};
      const out = [];
      for (const key of Object.keys(state)) {
        const row = state[key];
        const frames = row.frames.splice(0, row.frames.length);
        const closed = row.closed;
        const error = row.error || "";
        row.closed = null;
        row.error = "";
        if (row.open || error || closed != null || frames.length) out.push({ key, open: !!row.open, error, closed, frames });
      }
      return out;
    })()`) as LivePumpRow[];
    for (const row of rows) {
      const channel = searchChannels.get(row.key);
      if (!channel) continue;
      if (row.open) markOpen(channel);
      for (const frame of row.frames) channel.onMessage(frame);
      if (row.error) {
        channel.failure = row.error;
        if (channel.connected) channel.onError(row.error);
      } else if (row.closed != null && !channel.connected) {
        channel.failure = "The live search disconnected.";
      }
      if (row.closed != null && channel.connected) channel.onClose(row.closed);
    }
  } catch {
    // The trade window is navigating or already closed.
  } finally {
    pumping = false;
  }
}

function keepLiveWindowAwake(windowRef: BrowserWindow): void {
  if (windowRef.isDestroyed()) return;
  windowRef.webContents.setBackgroundThrottling(false);
  try { windowRef.setOpacity(0); } catch { /* this desktop ignores opacity */ }
  try { windowRef.setSkipTaskbar(true); } catch { /* optional */ }
  windowRef.setBounds({ x: 0, y: -3200, width: 480, height: 320 });
  if (!windowRef.isVisible()) windowRef.showInactive();
}

async function ensureLiveWindow(): Promise<BrowserWindow> {
  if (liveWindow && !liveWindow.isDestroyed()) return liveWindow;
  liveWindow = new BrowserWindow({
    show: false,
    skipTaskbar: true,
    focusable: false,
    opacity: 0,
    x: 0,
    y: -3200,
    width: 480,
    height: 320,
    title: "Reliquary trade",
    webPreferences: {
      session: tradeSessionPartition(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      paintWhenInitiallyHidden: true,
    },
  });
  liveWindow.webContents.setBackgroundThrottling(false);
  liveWindow.webContents.setAudioMuted(true);
  await liveWindow.loadURL("about:blank");
  keepLiveWindowAwake(liveWindow);
  try {
    await attachLiveDebugger(liveWindow);
  } catch (error) {
    console.log(`[live] debugger unavailable: ${error instanceof Error ? error.message : "unknown"}`);
  }
  startLivePump(liveWindow);
  return liveWindow;
}

export function closeLiveBrowserSocket(): void {
  watchGeneration += 1;
  searchChannels.clear();
  if (pumpTimer) {
    clearInterval(pumpTimer);
    pumpTimer = null;
  }
  requestSearch.clear();
  debuggerAttached = false;
  const open = liveWindow;
  liveWindow = null;
  if (open && !open.isDestroyed()) {
    open.webContents.setAudioMuted(true);
    open.destroy();
  }
}

export function closeLiveBrowserSocketFor(searchKey: string): void {
  searchChannels.delete(searchKey);
  if (liveWindow && !liveWindow.isDestroyed()) {
    void liveWindow.webContents.executeJavaScript(
      `try { window.__reliquarySockets?.[${JSON.stringify(searchKey)}]?.close(); delete window.__reliquaryLiveState?.[${JSON.stringify(searchKey)}]; } catch { /* already closed */ }`,
    );
  }
  if (searchChannels.size === 0) closeLiveBrowserSocket();
}

async function ensureTradeOrigin(windowRef: BrowserWindow): Promise<void> {
  if (!windowRef.webContents.getURL().startsWith("https://www.pathofexile.com/")) {
    await windowRef.loadURL("https://www.pathofexile.com/trade2");
  }
  const deadline = Date.now() + 60_000;
  let revealed = false;
  while (Date.now() < deadline) {
    const title = windowRef.webContents.getTitle();
    const address = windowRef.webContents.getURL();
    if (/just a moment|attention required|verify you are human/i.test(title)) {
      if (!revealed) {
        revealed = true;
        windowRef.setTitle("Reliquary — complete trade site verification");
        windowRef.show();
        windowRef.focus();
      }
    } else if (address.includes("pathofexile.com") && title && !address.startsWith("about:")) {
      if (revealed) {
        windowRef.setOpacity(0);
        windowRef.setBounds({ x: 0, y: 0, width: 1, height: 1 });
      }
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("Cloudflare is still blocking the trade site. Finish the check in the verification window, then Watch again.");
}

export async function watchTradeLivePage(
  searchKey: string,
  jar: string,
  wsUrl: string,
  handlers: {
    onOpen: (searchId: string) => void;
    onMessage: (data: string) => void;
    onError: (detail: string) => void;
    onClose: (code: number) => void;
  },
  timeoutMs = 25_000,
): Promise<void> {
  const generation = watchGeneration;
  await syncTradeCookies(jar);
  const windowRef = await ensureLiveWindow();
  const channel: LiveChannel = {
    connected: false,
    failure: null,
    socketSearchId: searchIdFromSocket(wsUrl),
    ...handlers,
  };
  searchChannels.set(searchKey, channel);
  await ensureTradeOrigin(windowRef);
  await windowRef.webContents.executeJavaScript(`(() => {
    const key = ${JSON.stringify(searchKey)};
    const url = ${JSON.stringify(wsUrl)};
    window.__reliquarySockets = window.__reliquarySockets || {};
    window.__reliquaryLiveState = window.__reliquaryLiveState || {};
    try { window.__reliquarySockets[key]?.close(); } catch { /* already closed */ }
    const row = { open: false, error: "", closed: null, frames: [] };
    window.__reliquaryLiveState[key] = row;
    const socket = new WebSocket(url);
    window.__reliquarySockets[key] = socket;
    socket.binaryType = "arraybuffer";
    socket.onopen = () => { row.open = true; };
    socket.onmessage = (event) => {
      let text = "";
      if (typeof event.data === "string") text = event.data;
      else if (event.data instanceof ArrayBuffer) text = new TextDecoder().decode(event.data);
      if (text) row.frames.push(text);
    };
    socket.onerror = () => {
      if (!row.open) row.error = "The live search connection failed. Sign in under Settings, then Watch again.";
    };
    socket.onclose = (event) => { row.closed = typeof event.code === "number" ? event.code : 0; };
  })()`);
  keepLiveWindowAwake(windowRef);

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (generation !== watchGeneration || !searchChannels.has(searchKey)) throw new Error("Live watch was replaced.");
    if (channel.connected) return;
    if (channel.failure) {
      const detail = channel.failure;
      closeLiveBrowserSocketFor(searchKey);
      throw new Error(detail);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  closeLiveBrowserSocketFor(searchKey);
  throw new Error("The live socket did not connect. Sign in under Settings, then Watch again.");
}
