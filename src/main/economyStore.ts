import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { ECONOMY_CATEGORIES, economyCategory, parseEconomy, type EconomyRefreshStep, type EconomySnapshot } from "../core/economy.js";

/** Quiet gap between category requests so a full refresh stays one request at a time. */
export const ECONOMY_REFRESH_GAP_MS = 1500;
/** Extra wait after poe.ninja asks us to slow down, then that category is tried once more. */
export const ECONOMY_REFRESH_BACKOFF_MS = 8000;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function leagueSlug(league: string): string {
  const slug = league.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!slug) throw new Error("Choose a league before loading economy prices.");
  return slug;
}

function snapshotFile(root: string, league: string, category: string): string {
  const known = economyCategory(category);
  if (!known) throw new Error("That economy category is not on poe.ninja.");
  return path.join(root, "economy", leagueSlug(league), `${known.id}.json`);
}

/** The last prices saved for this league and category, or nothing if Refresh has not been used. */
export async function readSavedEconomy(root: string, league: string, category: string): Promise<EconomySnapshot | null> {
  try {
    const raw = await readFile(snapshotFile(root, league, category), "utf8");
    const snapshot = JSON.parse(raw) as EconomySnapshot;
    const known = economyCategory(category);
    if (!snapshot || !Array.isArray(snapshot.items) || snapshot.league !== league.trim() || snapshot.category !== known?.id) return null;
    return snapshot;
  } catch {
    return null;
  }
}

/** Downloads every price in one poe.ninja category and replaces the saved copy. */
export async function refreshSavedEconomy(
  root: string,
  league: string,
  category: string,
  fetchImpl: typeof fetch = fetch,
): Promise<EconomySnapshot> {
  const known = economyCategory(category);
  const name = league.trim();
  if (!known) throw new Error("That economy category is not on poe.ninja.");
  if (!name) throw new Error("Choose a league before loading economy prices.");
  const url = `https://poe.ninja/poe2/api/economy/exchange/current/overview?league=${encodeURIComponent(name)}&type=${encodeURIComponent(known.id)}`;
  const response = await fetchImpl(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": "Reliquary/1.2 (personal stash ledger)",
    },
  });
  if (!response.ok) throw new Error(`poe.ninja did not return ${known.label} prices (${response.status}).`);
  const snapshot = parseEconomy(name, known.id, await response.json(), new Date().toISOString());
  const file = snapshotFile(root, name, known.id);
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
  try {
    const total = ECONOMY_CATEGORIES.length;
    for (let index = 0; index < total; index += 1) {
      const entry = ECONOMY_CATEGORIES[index]!;
      if (index > 0) await pause(ECONOMY_REFRESH_GAP_MS);
      options.onStep?.({ league: name, category: entry.id, label: entry.label, index, total, snapshot: null });
      let snapshot: EconomySnapshot;
      try {
        snapshot = await refreshSavedEconomy(root, name, entry.id, fetchImpl);
      } catch (error) {
        if (!refusedStatus(error)) throw error;
        await pause(ECONOMY_REFRESH_BACKOFF_MS);
        snapshot = await refreshSavedEconomy(root, name, entry.id, fetchImpl);
      }
      options.onStep?.({ league: name, category: entry.id, label: entry.label, index, total, snapshot });
    }
    return total;
  } finally {
    bulkRunning = false;
  }
}
