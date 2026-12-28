import { diffSnapshots } from "./diff.js";
import { isTabletItem } from "./strategy.js";
import { isSharedTrialItem } from "./trials.js";
import type { ItemSnapshot, PriceQuote, StashSnapshot } from "./types.js";

const CURRENCY_CLASSES = new Set(["currency", "stackablecurrency", "map", "mapfragment", "atlasregionupgradeitem"]);

export function isInventoryCurrency(item: ItemSnapshot): boolean {
  if (isTabletItem(item)) return false;
  if (item.rarity === "currency" || item.rarity === "Currency") return true;
  const klass = item.itemClass.toLowerCase();
  return CURRENCY_CLASSES.has(klass) || /currency|fragment|waystone/i.test(klass);
}

export function inventoryCellKey(x: number, y: number): string {
  return `${x},${y}`;
}

export function itemOccupiesCell(item: ItemSnapshot, x: number, y: number): boolean {
  return x >= item.x && x < item.x + Math.max(1, item.w) && y >= item.y && y < item.y + Math.max(1, item.h);
}

export function itemIsIgnored(item: ItemSnapshot, ignored: Iterable<string> | undefined): boolean {
  const cells = ignored instanceof Set ? ignored : new Set(ignored ?? []);
  if (!cells.size) return false;
  for (let dy = 0; dy < Math.max(1, item.h); dy += 1) {
    for (let dx = 0; dx < Math.max(1, item.w); dx += 1) {
      if (cells.has(inventoryCellKey(item.x + dx, item.y + dy))) return true;
    }
  }
  return false;
}

export function shouldAutoPriceInventoryItem(item: ItemSnapshot, ignored?: Iterable<string>): boolean {
  if (!item.identified || itemIsIgnored(item, ignored)) return false;
  if (isSharedTrialItem(item)) return true;
  return !isInventoryCurrency(item);
}

export function inventoryInstanceKey(item: ItemSnapshot): string {
  return `${item.x},${item.y},${item.w},${item.h},${item.priceKey}`;
}

export function diffInventory(previous: StashSnapshot | null, next: StashSnapshot): { added: ItemSnapshot[]; removed: ItemSnapshot[] } {
  const diff = diffSnapshots(previous, next);
  return { added: diff.added, removed: diff.removed };
}

export function capHistory(items: ItemSnapshot[], max: number): ItemSnapshot[] {
  if (items.length <= max) return items;
  return items.slice(0, max);
}

function normLine(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

/** The stored quote for this item. An exact quote still applies when only the wording or stored rolls changed. */
export function quoteForItem(item: ItemSnapshot, prices: Record<string, PriceQuote>): PriceQuote | undefined {
  const direct = prices[item.priceKey];
  if (direct) return direct;
  const mods = [...item.implicits, ...item.lines].map((line) => normLine(line.text)).sort();
  if (!mods.length) return undefined;
  const hits = Object.values(prices).filter((quote) => {
    if (quote.linesSkipped.length > 0 || quote.linesUsed.length !== mods.length) return false;
    const used = quote.linesUsed.map(normLine).sort();
    return used.every((line, index) => line === mods[index]);
  });
  return hits.length === 1 ? hits[0] : undefined;
}