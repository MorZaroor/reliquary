import { spawn } from "node:child_process";
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { app, BrowserWindow, globalShortcut, ipcMain, net, Notification, session, shell, type IpcMainInvokeEvent, type Session } from "electron";
import type { ReliquaryApp } from "../app/createApp.js";
import { createReliquaryApp } from "../app/createApp.js";
import { fixturePricer } from "../pricing/pricer.js";
import { tradeLeagueNames } from "../pricing/leagues.js";
import { tradeQueryUrl } from "../pricing/link.js";
import { livePricer, loadTradeStats } from "../pricing/live.js";
import { buildTradeQuery } from "../pricing/match.js";
import { resolveStrategy } from "../core/strategy.js";
import { FixtureSource } from "../reader/fixtureSource.js";
import { LinuxReaderSource } from "../reader/linuxSource.js";
import { CommandSecretStore } from "../secrets/keyring.js";
import { VaultFiles } from "../store/sqlite.js";
import type { AppState, ItemSnapshot, Settings, Strategy } from "../core/types.js";

function appRoot(): string {
  return app.getAppPath();
}
const secrets = new CommandSecretStore();
let memorySession: string | null = null;
let ledger: ReliquaryApp;
let windowRef: BrowserWindow | null = null;
let files: VaultFiles;
let seenToasts = new Set<string>();
let leagueCache: { at: number; names: string[] } | null = null;

async function listTradeLeagues(): Promise<string[]> {
  if (leagueCache && Date.now() - leagueCache.at < 30 * 60 * 1000) return leagueCache.names;
  const response = await fetch("https://www.pathofexile.com/api/trade2/data/leagues", {
    headers: {
      Accept: "application/json",
      "User-Agent": "Reliquary/0.1 (personal stash ledger)",
    },
  });
  if (!response.ok) throw new Error("Could not load the trade league list.");
  const names = tradeLeagueNames(await response.json());
  if (!names.length) throw new Error("Could not load the trade league list.");
  leagueCache = { at: Date.now(), names };
  return names;
}

async function openTradeLink(url: string): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("That trade link is not valid.");
  }
  const allowed = parsed.protocol === "https:" && parsed.hostname === "www.pathofexile.com" && parsed.pathname.startsWith("/trade2/search/");
  if (!allowed) {
    throw new Error("That link is not a trade search.");
  }
  await shell.openExternal(parsed.toString());
}

function cookieHeader(): string | null {
  return memorySession;
}

function stillOnLogin(url: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname === "www.pathofexile.com" || parsed.hostname === "pathofexile.com";
    if (!host) return true;
    return parsed.pathname === "/login" || parsed.pathname.startsWith("/login/");
  } catch {
    return true;
  }
}

async function tradeSessionSignedIn(jar: string): Promise<boolean | null> {
  try {
    const response = await net.fetch("https://www.pathofexile.com/my-account", {
      redirect: "manual",
      headers: {
        Accept: "text/html",
        Cookie: jar,
        "User-Agent": "Reliquary/0.1 (personal stash ledger)",
      },
    });
    if (response.status === 401 || response.status === 403) return null;
    const location = response.headers.get("location") ?? "";
    if (response.status >= 300 && response.status < 400) return !/\/login(?:\/|$|\?)/.test(location);
    return response.ok ? true : null;
  } catch {
    return null;
  }
}

async function refreshSession(): Promise<void> {
  const available = await secrets.available();
  ledger.setKeyringAvailable(available);
  if (!available) return;
  memorySession = await secrets.get();
  if (!memorySession) {
    ledger.setAuthed(false);
    return;
  }
  const signedIn = await tradeSessionSignedIn(memorySession);
  if (signedIn === false) {
    memorySession = null;
    await secrets.clear();
    ledger.setAuthed(false);
    return;
  }
  ledger.setAuthed(true);
}

function publish(state: AppState): void {
  windowRef?.webContents.send("reliquary:state", state);
  if (state.settings.notifications === "in_app") return;
  for (const toast of state.toasts) {
    if (seenToasts.has(toast.id)) continue;
    seenToasts.add(toast.id);
    if (Notification.isSupported()) new Notification({ title: "Reliquary", body: toast.text }).show();
  }
}

function registerHotkeys(settings: Settings): void {
  globalShortcut.unregisterAll();
  const bind = (accelerator: string, run: () => void) => {
    if (!accelerator) return;
    try {
      globalShortcut.register(accelerator, run);
    } catch {
      // Invalid accelerator strings are reported by the failed action, not a crash.
    }
  };
  bind(settings.hotkeys.forceScan, () => void ledger.scanNow());
  bind(settings.hotkeys.priceSelection, () => void ledger.enqueueSelected());
  bind(settings.hotkeys.toggleWindow, () => {
    if (!windowRef) return;
    if (windowRef.isVisible()) windowRef.hide();
    else windowRef.show();
  });
  bind(settings.hotkeys.panicHide, () => windowRef?.hide());
}

function installAutostart(settings: Settings): void {
  if (process.platform !== "linux") return;
  const file = path.join(homedir(), ".config", "autostart", "reliquary.desktop");
  if (settings.lifecycle === "manual") {
    if (existsSync(file)) unlinkSync(file);
    return;
  }
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(
    file,
    `[Desktop Entry]
Type=Application
Name=Reliquary
Comment=Personal Path of Exile 2 stash ledger
Exec=${process.execPath} ${appRoot()}
X-GNOME-Autostart-enabled=true
`,
  );
}

async function loginPartitionSignedIn(loginSession: Session): Promise<boolean> {
  try {
    const response = await loginSession.fetch("https://www.pathofexile.com/my-account", {
      redirect: "manual",
      headers: {
        Accept: "text/html",
        "User-Agent": "Reliquary/0.1 (personal stash ledger)",
      },
    });
    const location = response.headers.get("location") ?? "";
    if (response.status >= 300 && response.status < 400) return !/\/login(?:\/|$|\?)/.test(location);
    return response.ok;
  } catch {
    return false;
  }
}

let loginInFlight: Promise<AppState> | null = null;

async function ensureTradeLogin(): Promise<boolean> {
  if (cookieHeader()) {
    ledger.setAuthed(true);
    return true;
  }
  await beginLogin();
  const signedIn = Boolean(cookieHeader());
  ledger.setAuthed(signedIn);
  return signedIn;
}

function beginLogin(): Promise<AppState> {
  loginInFlight ??= login().finally(() => {
    loginInFlight = null;
  });
  return loginInFlight;
}

async function login(): Promise<AppState> {
  const loginSession = session.fromPartition("reliquary-login");
  const loginWindow = new BrowserWindow({
    width: 1100,
    height: 820,
    title: "Sign in to pathofexile.com",
    webPreferences: { session: loginSession, contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  await loginWindow.loadURL("https://www.pathofexile.com/login");
  const deadline = Date.now() + 5 * 60 * 1000;
  while (!loginWindow.isDestroyed() && Date.now() < deadline) {
    if (!stillOnLogin(loginWindow.webContents.getURL()) && (await loginPartitionSignedIn(loginSession))) {
      const cookies = await loginSession.cookies.get({});
      const sessionCookie = cookies.find((cookie) => cookie.name === "POESESSID");
      if (sessionCookie) {
        const jar = cookies
          .filter((cookie) => cookie.domain?.includes("pathofexile.com"))
          .map((cookie) => `${cookie.name}=${cookie.value}`)
          .join("; ");
        memorySession = jar;
        if (await secrets.available()) await secrets.set(jar);
        ledger.setAuthed(true);
        await loginSession.clearStorageData();
        loginWindow.close();
        return ledger.getState();
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 800));
  }
  return ledger.getState();
}

async function logout(): Promise<AppState> {
  memorySession = null;
  await secrets.clear();
  ledger.setAuthed(false);
  return ledger.getState();
}

function createWindow(): void {
  windowRef = new BrowserWindow({
    width: 1440,
    height: 900,
    title: "Reliquary",
    backgroundColor: "#16130f",
    webPreferences: {
      preload: path.join(appRoot(), "dist", "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  if (process.env.RELIQUARY_DEV === "1") void windowRef.loadURL("http://127.0.0.1:5173");
  else void windowRef.loadFile(path.join(appRoot(), "dist", "renderer", "index.html"));
  if (ledger.getState().settings.lifecycle === "with_game") windowRef.hide();
}

async function handle(_event: IpcMainInvokeEvent, method: string, payload?: unknown): Promise<unknown> {
  switch (method) {
    case "getState":
      return ledger.getState();
    case "updateSettings":
      await ledger.updateSettings(payload as Settings);
      registerHotkeys(ledger.getState().settings);
      installAutostart(ledger.getState().settings);
      return ledger.getState();
    case "scanNow":
      await ledger.scanNow();
      return ledger.getState();
    case "select": {
      const body = payload as { ids: string[]; mode?: "replace" | "toggle" };
      ledger.select(body.ids, body.mode);
      return ledger.getState();
    }
    case "enqueueSelected":
      await ledger.enqueueSelected(payload as never);
      return ledger.getState();
    case "enqueueItems": {
      const body = payload as { ids: string[]; strategy?: Strategy };
      await ledger.enqueueItems(body.ids, body.strategy);
      return ledger.getState();
    }
    case "cancelQueue":
      ledger.cancelQueue();
      return ledger.getState();
    case "dismissToast":
      ledger.dismissToast(String(payload));
      return ledger.getState();
    case "setSample":
      await ledger.setSample(Boolean(payload));
      return ledger.getState();
    case "fixtureSetOpen":
      await ledger.fixtureSetOpen(Boolean(payload));
      return ledger.getState();
    case "fixtureAlter":
      await ledger.fixtureAlter();
      return ledger.getState();
    case "login":
      return beginLogin();
    case "logout":
      return logout();
    case "exportVault":
      return ledger.exportVault(payload === "csv" ? "csv" : "json");
    case "listTradeLeagues":
      return listTradeLeagues();
    case "openExternal":
      await openTradeLink(String(payload ?? ""));
      return;
    default:
      throw new Error(`Unknown call ${method}`);
  }
}

async function attachTradeLinks(items: ItemSnapshot[], league: string): Promise<ItemSnapshot[]> {
  let stats: Awaited<ReturnType<typeof loadTradeStats>> = [];
  try {
    stats = await loadTradeStats();
  } catch {
    stats = [];
  }
  return Promise.all(items.map(async (item) => {
    const mode = resolveStrategy(item, "auto") === "trade_full" ? "full" : "simple";
    return { ...item, tradeUrl: await tradeQueryUrl(league, buildTradeQuery(item, stats, mode).query) };
  }));
}

app.whenReady().then(async () => {
  const dataRoot = path.join(app.getPath("userData"), "reliquary");
  files = new VaultFiles(dataRoot);
  await files.init();
  const settings = files.readSettings();
  const pricer =
    process.env.RELIQUARY_SAMPLE_PRICES === "1"
      ? fixturePricer()
      : livePricer({ cookieHeader: () => cookieHeader() });
  const reader =
    process.platform === "linux"
      ? new LinuxReaderSource(path.join(appRoot(), "native", "reader", "reliquary-reader"))
      : new FixtureSource(() => ledger?.getState().settings.league ?? settings.league);
  ledger = createReliquaryApp({
    reader,
    pricer,
    settings,
    persist: {
      load: (league) => files.load(league, ledger.getState().settings.separateLeagueDatabases),
      save: (league, vault) => files.save(league, ledger.getState().settings.separateLeagueDatabases, vault),
    },
    saveSettings: async (next) => files.writeSettings(next),
    tradeLinks: attachTradeLinks,
    ensureTradeLogin,
  });
  ledger.subscribe(publish);
  ledger.start();
  await refreshSession();
  registerHotkeys(settings);
  ipcMain.handle("reliquary", handle);
  createWindow();
  if (process.platform === "linux" && settings.lifecycle !== "manual") {
    const probe = spawn("pgrep", ["-f", "PathOfExile"]);
    probe.on("close", (code) => {
      if (code === 0) windowRef?.show();
    });
  }
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  ledger?.stop();
});
