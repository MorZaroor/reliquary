import { BrowserWindow, type Session } from "electron";
import { syncTradeCookies } from "./liveBrowserSocket.js";
import { tradeSessionPartition } from "./tradeSessionPartition.js";
import type { TradeGateState } from "../core/types.js";
const CHALLENGE_URL = "https://www.pathofexile.com/trade2";

let blocked = false;
let challengeWin: BrowserWindow | null = null;
let waitQueue: Array<() => void> = [];
let gateState: TradeGateState = { active: false };
let pollTimer: ReturnType<typeof setInterval> | null = null;
let parentWindow: BrowserWindow | null = null;
let onJarUpdated: ((jar: string) => void) | null = null;
let onPause: (() => void) | null = null;
let emitUi: (() => void) | null = null;

const PROBE_HEADERS = {
  Accept: "application/json",
  "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
};

export function configureTradeGate(options: {
  parent: () => BrowserWindow | null;
  onJarUpdated: (jar: string) => void;
  onPause: () => void;
  emitUi: () => void;
}): void {
  onJarUpdated = options.onJarUpdated;
  onPause = options.onPause;
  emitUi = options.emitUi;
  parentWindow = options.parent();
}

export function setTradeGateParent(parent: BrowserWindow | null): void {
  parentWindow = parent;
}

export function getTradeGateState(): TradeGateState {
  return { ...gateState };
}

export async function acquireTrade(): Promise<void> {
  if (!blocked) return;
  return new Promise((resolve) => waitQueue.push(resolve));
}

export async function responseLooksLikeChallenge(response: Response): Promise<boolean> {
  if (response.status === 429) return false;
  if (response.status === 403 || response.status === 503) return true;
  if (response.headers.get("cf-mitigated") === "challenge") return true;
  const type = response.headers.get("content-type") ?? "";
  if (!type.includes("text/html")) return false;
  const peek = await response.clone().text();
  return /just a moment|cf-challenge|challenge-platform|turnstile|attention required/i.test(peek);
}

export async function tradeGateFetch(url: string, init?: RequestInit): Promise<Response> {
  await acquireTrade();
  const response = await fetch(url, init);
  if (await responseLooksLikeChallenge(response)) {
    await openChallenge(url);
    await acquireTrade();
    return tradeGateFetch(url, init);
  }
  return response;
}

async function cookiesToJar(sess: Session): Promise<string> {
  const cookies = await sess.cookies.get({});
  return cookies
    .filter((cookie) => cookie.domain?.includes("pathofexile.com"))
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ");
}

async function tryFinishChallenge(): Promise<boolean> {
  if (!challengeWin || challengeWin.isDestroyed()) return false;
  const title = challengeWin.webContents.getTitle();
  const url = challengeWin.webContents.getURL();
  if (/just a moment/i.test(title) || /challenge|cdn-cgi/i.test(url)) return false;
  const jar = await cookiesToJar(tradeSession());
  if (!jar) return false;
  const probe = await fetch("https://www.pathofexile.com/api/trade2/data/leagues", {
    headers: { ...PROBE_HEADERS, Cookie: jar },
  }).catch(() => null);
  if (!probe?.ok || (await responseLooksLikeChallenge(probe))) return false;
  onJarUpdated?.(jar);
  await syncTradeCookies(jar);
  return true;
}

function tradeSession(): Session {
  return tradeSessionPartition();
}

function bumpUi(): void {
  emitUi?.();
}

function releaseWaiters(): void {
  blocked = false;
  gateState = { active: false };
  bumpUi();
  for (const resume of waitQueue) resume();
  waitQueue = [];
}

async function clearChallenge(): Promise<void> {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (challengeWin && !challengeWin.isDestroyed()) challengeWin.close();
  challengeWin = null;
  releaseWaiters();
}

async function openChallenge(triggerUrl: string): Promise<void> {
  onPause?.();
  if (challengeWin && !challengeWin.isDestroyed()) {
    gateState = {
      active: true,
      detail: "Complete the Cloudflare check in the verification window.",
      triggerUrl,
    };
    blocked = true;
    bumpUi();
    challengeWin.show();
    challengeWin.focus();
    return;
  }
  blocked = true;
  gateState = {
    active: true,
    detail: "Path of Exile trade needs human verification. Use the popup, then continue here.",
    triggerUrl,
  };
  bumpUi();
  const parent = parentWindow && !parentWindow.isDestroyed() ? parentWindow : null;
  challengeWin = new BrowserWindow({
    width: 920,
    height: 760,
    parent: parent ?? undefined,
    modal: Boolean(parent),
    title: "Trade site verification",
    autoHideMenuBar: true,
    webPreferences: {
      session: tradeSessionPartition(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const load = triggerUrl.startsWith("https://www.pathofexile.com") ? triggerUrl : CHALLENGE_URL;
  await challengeWin.loadURL(load);
  challengeWin.on("closed", () => {
    challengeWin = null;
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  });
  pollTimer = setInterval(() => {
    void tryFinishChallenge().then((ok) => {
      if (ok) void clearChallenge();
    });
  }, 2000);
}

export function refreshTradeChallenge(): void {
  if (!challengeWin || challengeWin.isDestroyed()) {
    void openChallenge(CHALLENGE_URL);
    return;
  }
  challengeWin.webContents.reload();
}

export function focusTradeChallenge(): void {
  if (!challengeWin || challengeWin.isDestroyed()) {
    void openChallenge(CHALLENGE_URL);
    return;
  }
  challengeWin.show();
  challengeWin.focus();
}

export async function completeTradeChallenge(): Promise<boolean> {
  const jar = await cookiesToJar(tradeSession());
  if (jar) onJarUpdated?.(jar);
  const ok = await tryFinishChallenge();
  if (ok) await clearChallenge();
  return ok;
}

export function closeTradeChallenge(): void {
  void clearChallenge();
}
