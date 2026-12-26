import type { ItemSnapshot } from "../core/types.js";
import type { Rates } from "./convert.js";

export interface ExchangePrice {
  name: string;
  divine: number;
}

export interface ExchangeOverview {
  primary: string;
  rates: Rates;
  prices: ExchangePrice[];
}

export function ninjaCategory(item: Pick<ItemSnapshot, "name" | "baseType" | "itemClass" | "rarity" | "icon">): string | null {
  const blob = `${item.itemClass} ${item.baseType} ${item.name}`.toLowerCase();
  if (blob.includes("uncut")) return "UncutGems";
  if (blob.includes("lineage")) return "LineageSupportGems";
  if (blob.includes("idol")) return "Idols";
  if (/\brunes?\b/.test(blob) || blob.includes("soulcore") || blob.includes("soul core")) {
    if (blob.includes("idol")) return "Idols";
    if (/\brunes?\b/.test(blob)) return "Runes";
    return "SoulCores";
  }
  if (blob.includes("essence")) return "Essences";
  if (blob.includes("omen")) return "Ritual";
  if (blob.includes("emotion") || blob.includes("delirium")) return "Delirium";
  if (blob.includes("catalyst") || blob.includes("breach splinter") || blob.includes("breachstone")) return "Breach";
  if (blob.includes("splinter") || blob.includes("fragment") || blob.includes("reliquary key") || /\bfate\b/.test(blob)) return "Fragments";
  if (blob.includes("expedition") || blob.includes("artifact")) return "Expedition";
  if (blob.includes("verisium")) return "Verisium";
  if (blob.includes("abyss")) return "Abyss";
  if (/forgemark|bloodmark|bloodvial|sanguar|bloodstone|sovereign iron|sanguine iron|crimson iron|vermilion gold|auric gold|eternal gold|scarlet hide|incurable hide|undying hide/.test(blob)) return "Forgemarks";
  const kind = `${item.rarity} ${item.itemClass}`.toLowerCase();
  if (kind.includes("currency")) return "Currency";
  return null;
}

export function parseExchange(payload: unknown): ExchangeOverview {
  const body = payload && typeof payload === "object" ? (payload as { core?: unknown; items?: unknown; lines?: unknown }) : {};
  const core = body.core && typeof body.core === "object" ? (body.core as { primary?: unknown; rates?: unknown }) : {};
  const primary = typeof core.primary === "string" && core.primary ? core.primary : "divine";
  const rateTable = core.rates && typeof core.rates === "object" ? (core.rates as Record<string, unknown>) : {};
  const perDivine = (key: string) => (typeof rateTable[key] === "number" && rateTable[key] > 0 ? (rateTable[key] as number) : null);
  const chaosPerDivine = perDivine("chaos");
  const exaltedPerDivine = perDivine("exalted");
  const names = new Map<string, string>();
  if (Array.isArray(body.items)) {
    for (const row of body.items) {
      if (!row || typeof row !== "object") continue;
      const id = (row as { id?: unknown }).id;
      const name = (row as { name?: unknown }).name;
      if (typeof id === "string" && typeof name === "string") names.set(id, name);
    }
  }
  const prices: ExchangePrice[] = [];
  if (Array.isArray(body.lines)) {
    for (const row of body.lines) {
      if (!row || typeof row !== "object") continue;
      const id = (row as { id?: unknown }).id;
      const value = (row as { primaryValue?: unknown }).primaryValue;
      const name = typeof id === "string" ? names.get(id) : undefined;
      if (!name || typeof value !== "number" || !Number.isFinite(value)) continue;
      prices.push({ name, divine: value });
    }
  }
  return {
    primary,
    rates: {
      chaosPerDivine,
      chaosPerExalted: chaosPerDivine != null && exaltedPerDivine != null ? chaosPerDivine / exaltedPerDivine : null,
    },
    prices,
  };
}

export function findExchangePrice(overview: ExchangeOverview, name: string): ExchangePrice | null {
  const wanted = name.toLowerCase();
  return overview.prices.find((price) => price.name.toLowerCase() === wanted) ?? null;
}
