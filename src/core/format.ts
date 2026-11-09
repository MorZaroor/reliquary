import type { ItemSnapshot, PriceQuote, StashSnapshot } from "./types.js";

export function formatAmount(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : abs >= 0.01 ? 2 : 4;
  return value
    .toFixed(digits)
    .replace(/(\.\d*?)0+$/, "$1")
    .replace(/\.$/, "");
}

/** Higher chaos value first. Items with no price sort last. */
export function comparePriceDesc(left: PriceQuote | undefined, right: PriceQuote | undefined): number {
  const score = (quote: PriceQuote | undefined) => {
    if (!quote) return null;
    return quote.chaos ?? Number.NEGATIVE_INFINITY;
  };
  const a = score(left);
  const b = score(right);
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  return b - a;
}

export function formatQuote(quote: PriceQuote): string {
  const primary = `${formatAmount(quote.amount)} ${quote.currency}`;
  const extras: string[] = [];
  if (quote.currency.toLowerCase() !== "divine" && quote.divine != null) {
    extras.push(`≈ ${formatAmount(quote.divine)} divine`);
  }
  if (quote.currency.toLowerCase() !== "exalted" && quote.exalted != null) {
    extras.push(`≈ ${formatAmount(quote.exalted)} exalted`);
  }
  if (quote.currency.toLowerCase() !== "chaos" && quote.chaos != null) {
    extras.push(`≈ ${formatAmount(quote.chaos)} chaos`);
  }
  return extras.length ? `${primary} (${extras.join(" · ")})` : primary;
}

export function tabLabel(path: string[], name: string): string {
  return [...path, name].filter(Boolean).join(" / ");
}

export interface WorthSummary {
  chaos: number;
  divine: number;
  priced: number;
  unpriced: number;
  stale: number;
  complete: boolean;
}

export function summarizeWorth(
  items: ItemSnapshot[],
  prices: Record<string, PriceQuote>,
  now: number,
  staleAfterHours: number,
): WorthSummary {
  let chaos = 0;
  let divine = 0;
  let priced = 0;
  let unpriced = 0;
  let stale = 0;
  let complete = true;
  const staleMs = staleAfterHours * 60 * 60 * 1000;
  for (const item of items) {
    const quote = prices[item.priceKey];
    if (!quote) {
      unpriced += 1;
      complete = false;
      continue;
    }
    priced += 1;
    if (now - Date.parse(quote.pricedAt) > staleMs) stale += 1;
    if (quote.chaos == null || quote.divine == null) {
      complete = false;
      continue;
    }
    chaos += quote.chaos;
    divine += quote.divine;
  }
  return { chaos, divine, priced, unpriced, stale, complete };
}

export function snapshotWorth(
  snapshot: StashSnapshot | null,
  prices: Record<string, PriceQuote>,
  now: number,
  staleAfterHours: number,
): WorthSummary {
  return summarizeWorth(snapshot?.items ?? [], prices, now, staleAfterHours);
}
