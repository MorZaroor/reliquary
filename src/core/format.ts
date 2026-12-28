import type { ItemSnapshot, PriceCurrency, PriceQuote, StashSnapshot } from "./types.js";

export interface CurrencyDisplayRates {
  exaltedPerDivine: number | null;
  chaosPerDivine: number | null;
}

function currencyName(currency: string): string {
  return currency.trim().toLowerCase().replace(/ orb$/, "");
}

function isDivineCurrency(currency: string): boolean {
  return currencyName(currency) === "divine";
}

function isTradeOrbCurrency(currency: string): boolean {
  const name = currencyName(currency);
  return name === "exalted" || name === "chaos";
}

/** Convert a stored divine price with league Currency rates. Trade quotes already in exalted or chaos stay as listed. */
export function displayQuoteAmount(
  quote: PriceQuote,
  display: PriceCurrency,
  rates: CurrencyDisplayRates,
): { amount: number; currency: string } {
  if (isTradeOrbCurrency(quote.currency) || !isDivineCurrency(quote.currency)) {
    return { amount: quote.amount, currency: quote.currency };
  }
  const divine = quote.divine ?? quote.amount;
  if (display === "exalted" && rates.exaltedPerDivine) {
    return { amount: divine * rates.exaltedPerDivine, currency: "exalted" };
  }
  if (display === "chaos" && rates.chaosPerDivine) {
    return { amount: divine * rates.chaosPerDivine, currency: "chaos" };
  }
  return { amount: divine, currency: "divine" };
}

export function formatDisplayQuote(
  quote: PriceQuote,
  display: PriceCurrency = "divine",
  rates: CurrencyDisplayRates = { exaltedPerDivine: null, chaosPerDivine: null },
): string {
  const shown = displayQuoteAmount(quote, display, rates);
  if (shown.currency === quote.currency && shown.amount === quote.amount) return formatQuote(quote);
  return `${formatAmount(shown.amount)} ${shown.currency}`;
}

/** Table price for a stack: total, then the each price in brackets. */
export function formatTableQuote(
  quote: PriceQuote,
  stackSize: number,
  display: PriceCurrency = "divine",
  rates: CurrencyDisplayRates = { exaltedPerDivine: null, chaosPerDivine: null },
): string {
  const total = formatDisplayQuote(quote, display, rates);
  const stack = Math.max(1, stackSize);
  if (stack <= 1) return total;
  const shown = displayQuoteAmount(quote, display, rates);
  return `${total} (${formatAmount(shown.amount / stack)} ${shown.currency} each)`;
}

export function formatWorthTotal(
  divine: number,
  display: PriceCurrency = "divine",
  rates: CurrencyDisplayRates = { exaltedPerDivine: null, chaosPerDivine: null },
): string {
  if (display === "exalted" && rates.exaltedPerDivine) {
    return `≈ ${formatAmount(divine * rates.exaltedPerDivine)} exalted`;
  }
  if (display === "chaos" && rates.chaosPerDivine) {
    return `≈ ${formatAmount(divine * rates.chaosPerDivine)} chaos`;
  }
  return `≈ ${divine.toFixed(2)} divine`;
}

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
