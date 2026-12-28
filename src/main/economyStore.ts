import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  ECONOMY_CATEGORIES,
  ECONOMY_PROBE_IDS,
  economyKind,
  economyLabel,
  parseEconomy,
  withSavedCurrencyRates,
  type EconomyCategory,
  type EconomyRefreshProgress,
  type EconomyRefreshStep,
  type EconomySnapshot,
} from "../core/economy.js";

/** Quiet gap between category requests so a full refresh stays one request at a time. */
export const ECONOMY_REFRESH_GAP_MS = 1500;
/** Extra wait after poe.ninja asks us to slow down, then that category is tried once more. */
export const ECONOMY_REFRESH_BACKOFF_MS = 8000;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const HEADERS = {
  Accept: "application/json",
  "User-Agent": "Reliquary/1.2 (personal stash ledger)",
};

function leagueSlug(league: string): string {
  const slug = league.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!slug) throw new Error("Choose a league before loading economy prices.");
  return slug;
}

function categoryId(category: string): string {
  const id = category.trim();
  if (!/^[A-Za-z][A-Za-z0-9]+$/.test(id)) throw new Error("That economy category is not on poe.ninja.");
  return id;
}

function leagueDir(root: string, league: string): string {
  return path.join(root, "economy", leagueSlug(league));
}

function snapshotFile(root: string, league: string, category: string): string {
  return path.join(leagueDir(root, league), `${categoryId(category)}.json`);
}

function categoriesFile(root: string, league: string): string {
  return path.join(leagueDir(root, league), "categories.json");
}

function overviewUrl(league: string, category: string, kind: "exchange" | "stash"): string {
  const type = encodeURIComponent(category);
  const leagueName = encodeURIComponent(league);
  return kind === "stash"
    ? `https://poe.ninja/poe2/api/economy/stash/current/item/overview?league=${leagueName}&type=${type}`
    : `https://poe.ninja/poe2/api/economy/exchange/current/overview?league=${leagueName}&type=${type}`;
}

async function fetchOverview(league: string, category: string, kind: "exchange" | "stash", fetchImpl: typeof fetch): Promise<unknown> {
  const response = await fetchImpl(overviewUrl(league, category, kind), { headers: HEADERS });
  if (!response.ok) throw new Error(`poe.ninja did not return ${economyLabel(category)} prices (${response.status}).`);
  return response.json();
}

function categoryFromId(id: string, kind?: "exchange" | "stash"): EconomyCategory {
  const known = ECONOMY_CATEGORIES.find((entry) => entry.id === id);
  return known ?? { id, label: economyLabel(id), kind: kind ?? economyKind(id) };
}

/** Categories saved for this league, or the seed list if Refresh all has not discovered them yet. */
export async function readEconomyCategories(root: string, league: string): Promise<EconomyCategory[]> {
  try {
    const raw = JSON.parse(await readFile(categoriesFile(root, league), "utf8")) as EconomyCategory[];
    if (Array.isArray(raw) && raw.every((entry) => entry && typeof entry.id === "string" && typeof entry.label === "string")) {
      return raw.map((entry) => ({ id: entry.id, label: entry.label, kind: entry.kind === "stash" ? "stash" : "exchange" }));
    }
  } catch {
    /* use seed or files below */
  }
  try {
    const files = await readdir(leagueDir(root, league));
    const ids = files.filter((file) => file.endsWith(".json") && file !== "categories.json").map((file) => file.replace(/\.json$/, ""));
    if (ids.length) return ids.map((id) => categoryFromId(id));
  } catch {
    /* seed */
  }
  return ECONOMY_CATEGORIES;
}

async function saveCategories(root: string, league: string, categories: EconomyCategory[]): Promise<void> {
  await mkdir(leagueDir(root, league), { recursive: true });
  await writeFile(categoriesFile(root, league), JSON.stringify(categories));
}

/** Asks poe.ninja which categories currently have prices. */
export async function discoverEconomyCategories(
  root: string,
  league: string,
  fetchImpl: typeof fetch = fetch,
  pause: (ms: number) => Promise<void> = wait,
): Promise<EconomyCategory[]> {
  const name = league.trim();
  if (!name) throw new Error("Choose a league before loading economy prices.");
  const found: EconomyCategory[] = [];
  const probed = [...new Set(ECONOMY_PROBE_IDS)];
  for (let index = 0; index < probed.length; index += 1) {
    const id = probed[index]!;
    if (index > 0) await pause(400);
    const preferred = economyKind(id);
    const order: Array<"exchange" | "stash"> = preferred === "stash" ? ["stash", "exchange"] : ["exchange", "stash"];
    for (const kind of order) {
      try {
        const payload = await fetchOverview(name, id, kind, fetchImpl);
        const snapshot = parseEconomy(name, id, payload, new Date().toISOString(), kind);
        if (!snapshot.items.length) continue;
        found.push(categoryFromId(id, snapshot.kind));
        break;
      } catch (error) {
        if (!refusedStatus(error)) continue;
        await pause(ECONOMY_REFRESH_BACKOFF_MS);
        try {
          const payload = await fetchOverview(name, id, kind, fetchImpl);
          const snapshot = parseEconomy(name, id, payload, new Date().toISOString(), kind);
          if (!snapshot.items.length) continue;
          found.push(categoryFromId(id, snapshot.kind));
          break;
        } catch {
          /* try the other overview */
        }
      }
    }
  }
  const categories = found.length ? found : ECONOMY_CATEGORIES;
  await saveCategories(root, name, categories);
  return categories;
}

/** The last prices saved for this league and category, or nothing if Refresh has not been used. */
export async function readSavedEconomy(root: string, league: string, category: string): Promise<EconomySnapshot | null> {
  try {
    const raw = await readFile(snapshotFile(root, league, category), "utf8");
    const snapshot = JSON.parse(raw) as EconomySnapshot;
    if (!snapshot || !Array.isArray(snapshot.items) || snapshot.league !== league.trim() || snapshot.category !== categoryId(category)) return null;
    if (snapshot.category !== "Currency") return snapshot;
    const filled = withSavedCurrencyRates(snapshot);
    if (filled !== snapshot) await writeFile(snapshotFile(root, league, category), JSON.stringify(filled));
    return filled;
  } catch {
    return null;
  }
}

export async function readAllSavedEconomy(root: string, league: string): Promise<EconomySnapshot[]> {
  const categories = await readEconomyCategories(root, league);
  const snapshots: EconomySnapshot[] = [];
  for (const category of categories) {
    const saved = await readSavedEconomy(root, league, category.id);
    if (saved) snapshots.push(saved);
  }
  return snapshots;
}

/** Downloads every price in one poe.ninja category and replaces the saved copy. */
export async function refreshSavedEconomy(
  root: string,
  league: string,
  category: string,
  fetchImpl: typeof fetch = fetch,
): Promise<EconomySnapshot> {
  const id = categoryId(category);
  const name = league.trim();
  if (!name) throw new Error("Choose a league before loading economy prices.");
  const categories = await readEconomyCategories(root, name);
  const known = categoryFromId(id, categories.find((entry) => entry.id === id)?.kind);
  const payload = await fetchOverview(name, id, known.kind, fetchImpl);
  let snapshot = parseEconomy(name, id, payload, new Date().toISOString(), known.kind);
  if (!snapshot.items.length && known.kind === "exchange") {
    const stashPayload = await fetchOverview(name, id, "stash", fetchImpl);
    snapshot = parseEconomy(name, id, stashPayload, new Date().toISOString(), "stash");
  }
  const file = snapshotFile(root, name, id);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(snapshot));
  return snapshot;
}

function refusedStatus(error: unknown): number | null {
  const message = error instanceof Error ? error.message : "";
  const status = Number(message.match(/\((\d{3})\)/)?.[1]);
  return status === 429 || status === 503 ? status : null;
}

let bulkRunning = false;
let bulkStep: EconomyRefreshStep | null = null;

function noteBulkStep(step: EconomyRefreshStep, onStep?: (step: EconomyRefreshStep) => void): void {
  bulkStep = step;
  onStep?.(step);
}

/** The in-flight Refresh all, if one is running, so the Economy page can restore the button. */
export function readEconomyRefreshProgress(): EconomyRefreshProgress {
  return { running: bulkRunning, step: bulkRunning ? bulkStep : null };
}

/** Saves every category, one request at a time, with a pause between them. */
export async function refreshAllSavedEconomy(
  root: string,
  league: string,
  options: {
    fetchImpl?: typeof fetch;
    pause?: (ms: number) => Promise<void>;
    onStep?: (step: EconomyRefreshStep) => void;
  } = {},
): Promise<number> {
  if (bulkRunning) throw new Error("A full price refresh is already running.");
  const name = league.trim();
  if (!name) throw new Error("Choose a league before loading economy prices.");
  const fetchImpl = options.fetchImpl ?? fetch;
  const pause = options.pause ?? wait;
  bulkRunning = true;
  bulkStep = null;
  try {
    const categories = await discoverEconomyCategories(root, name, fetchImpl, pause);
    const total = categories.length;
    for (let index = 0; index < total; index += 1) {
      const entry = categories[index]!;
      if (index > 0) await pause(ECONOMY_REFRESH_GAP_MS);
      noteBulkStep({ league: name, category: entry.id, label: entry.label, index, total, snapshot: null }, options.onStep);
      let snapshot: EconomySnapshot;
      try {
        snapshot = await refreshSavedEconomy(root, name, entry.id, fetchImpl);
      } catch (error) {
        if (!refusedStatus(error)) throw error;
        await pause(ECONOMY_REFRESH_BACKOFF_MS);
        snapshot = await refreshSavedEconomy(root, name, entry.id, fetchImpl);
      }
      noteBulkStep({ league: name, category: entry.id, label: entry.label, index, total, snapshot }, options.onStep);
    }
    return total;
  } finally {
    bulkRunning = false;
    bulkStep = null;
  }
}
