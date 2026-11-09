import { formatQuote, tabLabel } from "./format.js";
import type { PriceQuote, StashSnapshot } from "./types.js";

export function exportJson(snapshot: StashSnapshot | null, prices: Record<string, PriceQuote>): string {
  return JSON.stringify({ snapshot, prices }, null, 2);
}

function cell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

export function exportCsv(snapshot: StashSnapshot | null, prices: Record<string, PriceQuote>): string {
  const header = ["tab", "name", "base", "rarity", "ilvl", "stack", "lines", "price", "confidence", "priced_at"];
  const rows = (snapshot?.items ?? []).map((item) => {
    const quote = prices[item.priceKey];
    return [
      tabLabel(item.tabPath, item.tabName),
      item.name,
      item.baseType,
      item.rarity,
      String(item.ilvl),
      String(item.stackSize),
      [...item.implicits, ...item.lines].map((line) => line.text).join(" | "),
      quote ? formatQuote(quote) : "",
      quote?.confidence ?? "",
      quote?.pricedAt ?? "",
    ].map(cell).join(",");
  });
  return [header.join(","), ...rows].join("\n");
}
