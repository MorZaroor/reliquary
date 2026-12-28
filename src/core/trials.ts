import type { ItemDraft } from "./fingerprint.js";
import type { ItemLine, ItemSnapshot, PriceQuote } from "./types.js";

export const TRIAL_PRICE_MAX_AGE_MS = 2 * 24 * 60 * 60 * 1000;

export type UltimatumHint = "Deadly" | "Victorious" | "Cowardly";

const HINTS: UltimatumHint[] = ["Deadly", "Victorious", "Cowardly"];

function itemTitle(item: Pick<ItemSnapshot, "name" | "baseType">): string {
  return (item.baseType || item.name).trim();
}

export function isDjinnBarya(item: Pick<ItemSnapshot, "name" | "baseType">): boolean {
  const title = itemTitle(item);
  return title === "Djinn Barya" || item.name.trim() === "Djinn Barya";
}

export function isInscribedUltimatum(item: Pick<ItemSnapshot, "name" | "baseType">): boolean {
  const title = itemTitle(item);
  return title === "Inscribed Ultimatum" || item.name.trim() === "Inscribed Ultimatum";
}

/** Shared trial prices apply only to unused Djinn Barya and Inscribed Ultimatum keys. */
export function isSharedTrialItem(item: Pick<ItemSnapshot, "name" | "baseType">): boolean {
  return isDjinnBarya(item) || isInscribedUltimatum(item);
}

function parsePrefixedNumber(text: string, prefix: string): number | null {
  if (!text.toLowerCase().startsWith(prefix.toLowerCase())) return null;
  const value = Number(text.slice(prefix.length).trim());
  return Number.isFinite(value) && value > 0 ? value : null;
}

function hintFromLine(text: string): UltimatumHint | null {
  const trimmed = text.trim();
  return HINTS.find((hint) => trimmed === hint || trimmed.startsWith(`${hint} `) || trimmed.startsWith(`${hint}:`)) ?? null;
}

function scanLines(lines: ItemLine[]): { areaLevel?: number; trials?: number; ultimatumHint?: UltimatumHint } {
  const found: { areaLevel?: number; trials?: number; ultimatumHint?: UltimatumHint } = {};
  for (const line of lines) {
    const area = parsePrefixedNumber(line.text, "Area Level:");
    if (area != null) found.areaLevel = area;
    const trials = parsePrefixedNumber(line.text, "Number of Trials:");
    if (trials != null) found.trials = trials;
    const hint = hintFromLine(line.text);
    if (hint) found.ultimatumHint = hint;
  }
  return found;
}

/** Fill Area Level, Number of Trials, and ultimatum hint from scanned fields or printed item lines. */
export function withTrialFields<T extends ItemDraft | ItemSnapshot>(item: T): T {
  if (!isSharedTrialItem(item)) return item;
  const printed = scanLines([...item.implicits, ...item.lines]);
  const areaLevel = item.areaLevel && item.areaLevel > 0 ? item.areaLevel : printed.areaLevel;
  const trials = item.trials && item.trials > 0 ? item.trials : printed.trials;
  const ultimatumHint = item.ultimatumHint || printed.ultimatumHint;
  if (areaLevel == null && trials == null && !ultimatumHint) return item;
  return {
    ...item,
    ...(areaLevel != null ? { areaLevel } : {}),
    ...(trials != null ? { trials } : {}),
    ...(ultimatumHint ? { ultimatumHint } : {}),
  };
}

/**
 * Match key for a saved trial price.
 * Djinn Barya: item level, printed Area Level, Number of Trials.
 * Inscribed Ultimatum: those three plus Deadly/Victorious/Cowardly when the item shows one.
 */
export function trialCacheKey(item: ItemSnapshot): string | null {
  if (!isSharedTrialItem(item)) return null;
  if (!(item.ilvl > 0) || !(item.areaLevel && item.areaLevel > 0) || !(item.trials && item.trials > 0)) return null;
  const kind = isInscribedUltimatum(item) ? "ultimatum" : "barya";
  const hint = isInscribedUltimatum(item) ? (item.ultimatumHint ?? "") : "";
  return `${kind}\0${item.ilvl}\0${item.areaLevel}\0${item.trials}\0${hint}`;
}

export function cachedTrialQuote(
  item: ItemSnapshot,
  cache: Record<string, PriceQuote>,
  now: number,
): PriceQuote | null {
  const key = trialCacheKey(item);
  if (!key) return null;
  const quote = cache[key];
  if (!quote) return null;
  if (now - Date.parse(quote.pricedAt) > TRIAL_PRICE_MAX_AGE_MS) return null;
  return { ...quote, priceKey: item.priceKey };
}

export function trialCacheStale(item: ItemSnapshot, cache: Record<string, PriceQuote>, now: number): boolean {
  const key = trialCacheKey(item);
  if (!key) return true;
  const quote = cache[key];
  if (!quote) return true;
  return now - Date.parse(quote.pricedAt) > TRIAL_PRICE_MAX_AGE_MS;
}
