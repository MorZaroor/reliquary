import { spawn } from "node:child_process";
import { existsSync, mkdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { app, BrowserWindow, globalShortcut, ipcMain, Notification, safeStorage, session, shell, type IpcMainInvokeEvent, type Session } from "electron";
import type { ReliquaryApp } from "../app/createApp.js";
import { createReliquaryApp } from "../app/createApp.js";
import { fixturePricer } from "../pricing/pricer.js";
import { tradeLeagueNames } from "../pricing/leagues.js";
import { tradeQueryUrl } from "../pricing/link.js";
import { livePricer, loadTradeStats } from "../pricing/live.js";
import { buildTradeQuery } from "../pricing/match.js";
import { resolveStrategy } from "../core/strategy.js";
import { fetchGuideDocument } from "./guideFetch.js";
import { saveGuideBuild } from "./buildExport.js";
import { deleteGuide, readGuide, readPreviousGuide, writeGuide } from "./guideStore.js";
import { readAllSavedEconomy, readEconomyCategories, readEconomyRefreshProgress, readSavedEconomy, refreshAllSavedEconomy, refreshSavedEconomy } from "./economyStore.js";
import { diffGuides } from "../core/guideDiff.js";
import { ECONOMY_ALL } from "../core/economy.js";
import { readEconomyItems } from "./economyItems.js";
import { readAtlasTree } from "./atlasTreeStore.js";
import { readClassBackdrop, readGroupRing, readPassiveTree } from "./passiveTreeStore.js";
import { FixtureSource } from "../reader/fixtureSource.js";
import { LinuxReaderSource } from "../reader/linuxSource.js";
import { CommandSecretStore } from "../secrets/keyring.js";
import { clearPersistedSession, loadPersistedSession, savePersistedSession } from "./tradeSession.js";
import { requestHideoutTravel, watchLiveSearches, type LiveWatchControl } from "./liveWatch.js";
import { VaultFiles } from "../store/sqlite.js";
import type { AppState, ItemSnapshot, Settings, Strategy } from "../core/types.js";

import { appRoot, distPath } from "./appRoot.js";
import { closeLiveBrowserSocket } from "./liveBrowserSocket.js";
import {
  acquireTrade,
  closeTradeChallenge,
  completeTradeChallenge,
  configureTradeGate,
  focusTradeChallenge,
  getTradeGateState,
  refreshTradeChallenge,
  setTradeGateParent,
  tradeGateFetch,
} from "./tradeGate.js";
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion,IntensiveWakeUpThrottling");

const secrets = new CommandSecretStore();
let memorySession: string | null = null;
let liveControl: LiveWatchControl | null = null;
let ledger: ReliquaryApp;
let windowRef: BrowserWindow | null = null;
let files: VaultFiles;
let dataRoot = "";
let seenToasts = new Set<string>();
let leagueCache: { at: number; names: string[] } | null = null;

async function listTradeLeagues(refresh = false): Promise<string[]> {
  if (!refresh && leagueCache && Date.now() - leagueCache.at < 30 * 60 * 1000) return leagueCache.names;
  const response = await tradeGateFetch("https://www.pathofexile.com/api/trade2/data/leagues", {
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

async function openItemTrade(payload: unknown): Promise<void> {
  const item = payload as ItemSnapshot;
  if (!item || typeof item !== "object" || !item.baseType && !item.name) throw new Error("That item could not be searched.");
  const appState = ledger.getState();
  let stats: Awaited<ReturnType<typeof loadTradeStats>> = [];
  try {
    stats = await loadTradeStats(tradeGateFetch);
  } catch {
    stats = [];
  }
  const mode = resolveStrategy(item, appState.settings.defaultStrategy) === "trade_full" ? "full" : "simple";
  await openTradeLink(await tradeQueryUrl(appState.settings.league, buildTradeQuery(item, stats, mode).query));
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

async function refreshSession(): Promise<void> {
  const keyring = await secrets.available();
  const encrypted = safeStorageAvailable();
  ledger.setKeyringAvailable(keyring || encrypted);
  memorySession = await loadPersistedSession(secrets, dataRoot);
  if (memorySession) {
    const { syncTradeCookies } = await import("./liveBrowserSocket.js");
    await syncTradeCookies(memorySession);
  }
  ledger.setAuthed(Boolean(memorySession));
}

function safeStorageAvailable(): boolean {
  try {
    return safeStorage.isEncryptionAvailable();
  } catch {
    return false;
  }
}

function withGate(state: AppState): AppState {
  return { ...state, tradeGate: getTradeGateState() };
}

function publish(state: AppState): void {
  windowRef?.webContents.send("reliquary:state", withGate(state));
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
        await savePersistedSession(secrets, dataRoot, jar);
        const { syncTradeCookies } = await import("./liveBrowserSocket.js");
        await syncTradeCookies(jar);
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
  await clearPersistedSession(secrets, dataRoot);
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
      preload: distPath("preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  if (process.env.RELIQUARY_DEV === "1") void windowRef.loadURL("http://127.0.0.1:5173");
  else void windowRef.loadFile(path.join(appRoot(), "dist", "renderer", "index.html"));
  if (ledger.getState().settings.lifecycle === "with_game") windowRef.hide();
  setTradeGateParent(windowRef);
  windowRef.on("close", () => {
    liveControl?.stop();
    liveControl = null;
    closeLiveBrowserSocket();
    closeTradeChallenge();
  });
  windowRef.on("closed", () => {
    windowRef = null;
  });
}

app.on("window-all-closed", () => {
  app.quit();
});

async function handle(event: IpcMainInvokeEvent, method: string, payload?: unknown): Promise<unknown> {
  switch (method) {
    case "getState":
      return withGate(ledger.getState());
    case "updateSettings":
      await ledger.updateSettings(payload as Settings);
      registerHotkeys(ledger.getState().settings);
      installAutostart(ledger.getState().settings);
      return ledger.getState();
    case "scanNow":
      await ledger.scanNow();
      return ledger.getState();
    case "forceInventoryCheck":
      await ledger.forceInventoryCheck();
      return ledger.getState();
    case "priceInventory":
      await ledger.priceInventory(payload === "all" ? "all" : "unpriced");
      return ledger.getState();
    case "priceInventoryItem":
      await ledger.priceInventoryItem(String(payload ?? ""));
      return ledger.getState();
    case "refreshKnownUniques":
      await ledger.refreshKnownUniques();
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
      return listTradeLeagues(Boolean(payload));
    case "openExternal":
      await openTradeLink(String(payload ?? ""));
      return;
    case "openItemTrade":
      await openItemTrade(payload);
      return;
    case "startLiveWatch":
      if (!cookieHeader()) await refreshSession();
      if (!cookieHeader()) await beginLogin();
      liveControl?.stop();
      liveControl = watchLiveSearches({
        searches: (ledger.getState().settings.liveSearches ?? []).map((search) => ({
          ...search,
          fetchLimit: Number.isFinite(search.fetchLimit) ? Math.max(0, search.fetchLimit) : 10,
        })),
        cookie: cookieHeader(),
        onHit: (hit) => windowRef?.webContents.send("reliquary:live", { type: "hit", hit }),
        onStatus: (status) => windowRef?.webContents.send("reliquary:live", { type: "status", status }),
      });
      return;
    case "stopLiveWatch":
      liveControl?.stop();
      liveControl = null;
      return;
    case "clearLiveHits":
      liveControl?.clear(String(payload ?? ""));
      return;
    case "forceFetchLive": {
      const body = payload as { searchId?: string; listingId?: string } | null;
      if (!liveControl) throw new Error("That live search is not running.");
      return liveControl.force(String(body?.searchId ?? ""), String(body?.listingId ?? ""));
    }
    case "travelToHideout": {
      const token = String(payload ?? "");
      const cookie = cookieHeader();
      if (!cookie) throw new Error("Sign in to the trade site first.");
      await requestHideoutTravel(token, cookie);
      return;
    }
    case "refreshTradeChallenge":
      refreshTradeChallenge();
      return withGate(ledger.getState());
    case "focusTradeChallenge":
      focusTradeChallenge();
      return;
    case "readGuide":
      return readGuide(dataRoot, String(payload ?? ""));
    case "readGuideDiff": {
      const id = String(payload ?? "");
      const current = readGuide(dataRoot, id);
      const previous = readPreviousGuide(dataRoot, id);
      if (!current || !previous) return null;
      return diffGuides(previous, current);
    }
    case "readPassiveTree":
      return readPassiveTree(dataRoot);
    case "readAtlasTree":
      return readAtlasTree(dataRoot);
    case "readClassBackdrop":
      return readClassBackdrop(dataRoot, String(payload ?? ""));
    case "readGroupRing":
      return readGroupRing(dataRoot);
    case "readEconomy": {
      const body = payload as { league?: string; category?: string } | null;
      const league = String(body?.league ?? "");
      const category = String(body?.category ?? "");
      if (category === ECONOMY_ALL) {
        const snapshots = await readAllSavedEconomy(dataRoot, league);
        if (!snapshots.length) return null;
        return {
          league,
          category: ECONOMY_ALL,
          fetchedAt: snapshots.map((entry) => entry.fetchedAt).sort().at(-1) ?? new Date().toISOString(),
          currencies: Object.assign({}, ...snapshots.map((entry) => entry.currencies)),
          items: snapshots.flatMap((entry) => entry.items.map((item) => ({ ...item, category: item.category ?? entry.category }))),
        };
      }
      return readSavedEconomy(dataRoot, league, category);
    }
    case "readAllEconomy":
      return readAllSavedEconomy(dataRoot, String(payload ?? ""));
    case "readEconomyCategories":
      return readEconomyCategories(dataRoot, String(payload ?? ""));
    case "refreshEconomy": {
      const body = payload as { league?: string; category?: string } | null;
      const snapshot = await refreshSavedEconomy(dataRoot, String(body?.league ?? ""), String(body?.category ?? ""));
      await ledger.applyMarketPrices();
      return snapshot;
    }
    case "refreshAllEconomy": {
      const body = payload as { league?: string } | null;
      const sender = event.sender;
      const total = await refreshAllSavedEconomy(dataRoot, String(body?.league ?? ""), {
        onStep: (step) => {
          if (!sender.isDestroyed()) sender.send("reliquary:economy", step);
        },
      });
      await ledger.applyMarketPrices();
      return total;
    }
    case "readEconomyRefreshProgress":
      return readEconomyRefreshProgress();
    case "readEconomyItems":
      return readEconomyItems(dataRoot);
    case "fetchGuide": {
      const body = payload as { id?: string; url?: string } | null;
      const id = String(body?.id ?? "");
      const previous = readGuide(dataRoot, id);
      const document = await fetchGuideDocument(String(body?.url ?? ""), windowRef);
      writeGuide(dataRoot, id, document);
      void readPassiveTree(dataRoot, true).catch(() => undefined);
      return previous ? { ...document, diff: diffGuides(previous, document) } : document;
    }
    case "deleteGuide":
      deleteGuide(dataRoot, String(payload ?? ""));
      return;
    case "saveGuideBuild": {
      const body = payload as { id?: string; variantId?: string } | null;
      return saveGuideBuild(dataRoot, String(body?.id ?? ""), String(body?.variantId ?? ""));
    }
    case "completeTradeChallenge":
      await completeTradeChallenge();
      return withGate(ledger.getState());
    default:
      throw new Error(`Unknown call ${method}`);
  }
}

async function attachTradeLinks(items: ItemSnapshot[], league: string): Promise<ItemSnapshot[]> {
  let stats: Awaited<ReturnType<typeof loadTradeStats>> = [];
  try {
    stats = await loadTradeStats(tradeGateFetch);
  } catch {
    stats = [];
  }
  return Promise.all(items.map(async (item) => {
    const mode = resolveStrategy(item, "auto") === "trade_full" ? "full" : "simple";
    return { ...item, tradeUrl: await tradeQueryUrl(league, buildTradeQuery(item, stats, mode).query) };
  }));
}

function dataRootScore(dir: string): number {
  const vault = path.join(dir, "vault.sqlite");
  if (existsSync(vault)) {
    try {
      return 1_000_000 + statSync(vault).size;
    } catch {
      return 1_000_000;
    }
  }
  const leaguesDir = path.join(dir, "leagues");
  if (existsSync(leaguesDir)) return 100;
  if (existsSync(path.join(dir, "settings.json"))) return 10;
  return 0;
}

function resolveDataRoot(): string {
  const primary = path.join(app.getPath("userData"), "reliquary");
  const candidates = [
    primary,
    path.join(homedir(), ".config", "reliquary", "reliquary"),
    path.join(homedir(), ".config", "Reliquary", "reliquary"),
  ];
  const ranked = [...new Set(candidates.map((dir) => path.resolve(dir)))]
    .map((dir) => ({ dir, score: dataRootScore(dir) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score);
  return ranked[0]?.dir ?? primary;
}

if (!app.isPackaged) app.setName("Reliquary");

app.whenReady().then(async () => {
  dataRoot = resolveDataRoot();
  files = new VaultFiles(dataRoot);
  await files.init();
  const settings = files.readSettings();
  const pricer =
    process.env.RELIQUARY_SAMPLE_PRICES === "1"
      ? fixturePricer()
      : livePricer({ cookieHeader: () => cookieHeader(), fetchImpl: tradeGateFetch });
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
    waitForTrade: acquireTrade,
    marketSnapshots: (league) => readAllSavedEconomy(dataRoot, league),
  });
  configureTradeGate({
    parent: () => windowRef,
    onJarUpdated: (jar) => {
      memorySession = jar;
      void savePersistedSession(secrets, dataRoot, jar).then(() => ledger.setAuthed(true));
    },
    onPause: () => {
      liveControl?.stop();
      liveControl = null;
    },
    emitUi: () => publish(ledger.getState()),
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
  liveControl?.stop();
  closeTradeChallenge();
  closeLiveBrowserSocket();
  ledger?.stop();
});
