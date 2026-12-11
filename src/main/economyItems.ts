import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildEconomyItemInfo, type EconomyItemInfo } from "../core/economyItems.js";

const SOURCES = {
  base: "https://repoe-fork.github.io/poe2/base_items.min.json",
  gems: "https://repoe-fork.github.io/poe2/skill_gems.min.json",
  augments: "https://repoe-fork.github.io/poe2/augments.min.json",
  flavour: "https://repoe-fork.github.io/poe2/flavour.min.json",
  mods: "https://repoe-fork.github.io/poe2/mods.min.json",
};

const CACHE_VERSION = 2;

const WEEK = 7 * 24 * 60 * 60 * 1000;

async function download(url: string): Promise<unknown> {
  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": "Reliquary/1.2 (personal stash ledger)",
    },
  });
  if (!response.ok) throw new Error(`Item text download failed (${response.status}).`);
  return response.json();
}

/** The in-game lines for economy items, downloaded once and kept beside the prices. */
export async function readEconomyItems(root: string): Promise<Record<string, EconomyItemInfo>> {
  const directory = path.join(root, "economy");
  const file = path.join(directory, "item-info.json");
  try {
    const age = Date.now() - (await stat(file)).mtimeMs;
    if (age < WEEK) {
      const saved = JSON.parse(await readFile(file, "utf8")) as { version?: number; items?: Record<string, EconomyItemInfo> };
      if (saved.version === CACHE_VERSION && saved.items && Object.keys(saved.items).length) return saved.items;
    }
  } catch {
    /* build below */
  }
  const [base, gems, augments, flavour, mods] = await Promise.all([
    download(SOURCES.base),
    download(SOURCES.gems),
    download(SOURCES.augments),
    download(SOURCES.flavour),
    download(SOURCES.mods),
  ]);
  const items = buildEconomyItemInfo(base, gems, augments, flavour, mods);
  await mkdir(directory, { recursive: true });
  await writeFile(file, JSON.stringify({ version: CACHE_VERSION, items }));
  return items;
}
