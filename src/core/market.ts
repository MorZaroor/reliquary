import { equivalents } from "../pricing/convert.js";
import { ninjaCategory } from "../pricing/ninja.js";
import type { EconomyListing, EconomySnapshot } from "./economy.js";
import { isInventoryCurrency } from "./inventory.js";
import type { ItemSnapshot, PriceQuote, StashTab } from "./types.js";

export const UNIQUE_PRICE_MAX_AGE_MS = 2 * 24 * 60 * 60 * 1000;

export function uniqueCacheKey(item: Pick<ItemSnapshot, "name" | "baseType" | "corrupted">): string {
  return `${item.name.trim().toLowerCase()}\0${item.baseType.trim().toLowerCase()}\0${item.corrupted ? "1" : "0"}`;
}

export function isCurrencyTabName(name: string): boolean {
  return name.trim().toLowerCase() === "currency";
}

export function itemOnCurrencyTab(item: ItemSnapshot, tabs: StashTab[] = []): boolean {
  if (isCurrencyTabName(item.tabName)) return true;
  const tab = tabs.find((entry) => entry.id === item.tabId);
  return tab ? isCurrencyTabName(tab.name) : false;
}

export function isUniqueItem(item: ItemSnapshot): boolean {
  return item.rarity.toLowerCase() === "unique";
}

export function isExchangeItem(item: ItemSnapshot): boolean {
  return !isUniqueItem(item) && (isInventoryCurrency(item) || ninjaCategory(item) != null);
}

function listingKey(name: string, baseType?: string | null, corrupted?: boolean | null): string {
  return `${name.trim().toLowerCase()}\0${(baseType ?? "").trim().toLowerCase()}\0${corrupted ? "1" : "0"}`;
}

export interface MarketBook {
  exchange: Map<string, { listing: EconomyListing; snapshot: EconomySnapshot }>;
  uniques: Map<string, { listing: EconomyListing; snapshot: EconomySnapshot }>;
}

export function buildMarketBook(snapshots: EconomySnapshot[]): MarketBook {
  const exchange = new Map<string, { listing: EconomyListing; snapshot: EconomySnapshot }>();
  const uniques = new Map<string, { listing: EconomyListing; snapshot: EconomySnapshot }>();
  for (const snapshot of snapshots) {
    const stash = snapshot.kind === "stash" || snapshot.items.some((item) => item.baseType);
    for (const listing of snapshot.items) {
      if (stash) {
        uniques.set(listingKey(listing.name, listing.baseType, listing.corrupted), { listing, snapshot });
      } else {
        exchange.set(listing.name.trim().toLowerCase(), { listing, snapshot });
      }
    }
  }
  return { exchange, uniques };
}

function quoteFromListing(
  item: ItemSnapshot,
  listing: EconomyListing,
  snapshot: EconomySnapshot,
  note: string,
): PriceQuote {
  const stack = Math.max(1, item.stackSize);
  const amount = listing.divine * stack;
  const chaosPerDivine = snapshot.items.find((entry) => entry.chaos != null && entry.divine)?.chaos != null
    ? (listing.chaos != null && listing.divine ? listing.chaos / listing.divine : null)
    : null;
  const rates = {
    chaosPerDivine: listing.chaos != null && listing.divine ? listing.chaos / listing.divine : chaosPerDivine,
    chaosPerExalted: null as number | null,
  };
  return {
    priceKey: item.priceKey,
    source: "ninja",
    strategy: "ninja",
    amount,
    currency: "divine",
    unitAmount: listing.divine,
    ...equivalents(amount, "divine", rates),
    confidence: "high",
    listingCount: listing.volume ?? 1,
    linesUsed: [],
    linesSkipped: [],
    pricedAt: snapshot.fetchedAt,
    note,
  };
}

export function marketQuoteFor(item: ItemSnapshot, book: MarketBook): PriceQuote | null {
  if (isUniqueItem(item)) {
    const exact = book.uniques.get(uniqueCacheKey(item));
    const fallback = exact ?? [...book.uniques.values()].find((entry) =>
      entry.listing.name.toLowerCase() === item.name.toLowerCase()
      && (!entry.listing.baseType || entry.listing.baseType.toLowerCase() === item.baseType.toLowerCase())
      && (entry.listing.corrupted == null || entry.listing.corrupted === item.corrupted),
    );
    return fallback ? quoteFromListing(item, fallback.listing, fallback.snapshot, "poe.ninja unique price.") : null;
  }
  const hit = book.exchange.get(item.baseType.trim().toLowerCase()) ?? book.exchange.get(item.name.trim().toLowerCase());
  if (hit) return quoteFromListing(item, hit.listing, hit.snapshot, "poe.ninja exchange price, in divine orbs per item.");
  return null;
}

export function cachedUniqueQuote(
  item: ItemSnapshot,
  cache: Record<string, PriceQuote>,
  now: number,
): PriceQuote | null {
  const quote = cache[uniqueCacheKey(item)];
  if (!quote) return null;
  if (now - Date.parse(quote.pricedAt) > UNIQUE_PRICE_MAX_AGE_MS) return null;
  return { ...quote, priceKey: item.priceKey };
}

export function uniqueCacheStale(item: ItemSnapshot, cache: Record<string, PriceQuote>, now: number): boolean {
  const quote = cache[uniqueCacheKey(item)];
  if (!quote) return true;
  return now - Date.parse(quote.pricedAt) > UNIQUE_PRICE_MAX_AGE_MS;
}
