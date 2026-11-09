import type { ItemLine, ItemSnapshot } from "../core/types.js";

export interface StatEntry {
  id: string;
  text: string;
  type: string;
}

export interface MatchedLine {
  id: string;
  text: string;
  min?: number;
  max?: number;
}

export function normalizeMod(text: string): string {
  return text
    .toLowerCase()
    .replace(/[+-]?\d+(?:\.\d+)?/g, "#")
    .replace(/[^a-z# %]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function tradeStatType(line: ItemLine): string {
  if (line.crafted) return "crafted";
  if (line.group === "implicit") return "implicit";
  if (line.group === "enchant") return "enchant";
  return "explicit";
}

export function lineRolls(line: ItemLine): number[] {
  const found = [...line.text.matchAll(/[+-]?\d+(?:\.\d+)?/g)].map((match) => Number(match[0]));
  return found.length ? found : line.values.filter((value) => Number.isFinite(value));
}

/** Same slack the trade site uses when a copied item is turned into a search. */
export function tradeWindow(values: number[]): { min: number; max: number } | undefined {
  const rolls = values.filter((value) => Number.isFinite(value));
  if (!rolls.length) return undefined;
  const basis = rolls.length >= 2 ? (rolls[0] + rolls[1]) / 2 : rolls[0];
  const low = basis * 0.8;
  const high = basis * 1.2;
  return { min: Math.floor(Math.min(low, high)), max: Math.ceil(Math.max(low, high)) };
}

export function matchLines(lines: ItemLine[], stats: StatEntry[]): { matched: MatchedLine[]; unmatched: string[] } {
  const catalog = stats.map((stat) => ({ ...stat, norm: normalizeMod(stat.text) }));
  const matched: MatchedLine[] = [];
  const unmatched: string[] = [];
  for (const line of lines) {
    const norm = normalizeMod(line.text);
    const type = tradeStatType(line);
    const stat = catalog.find((entry) => entry.type === type && entry.norm === norm);
    if (!stat) {
      unmatched.push(line.text);
      continue;
    }
    const window = tradeWindow(lineRolls(line));
    matched.push({ id: stat.id, text: line.text, ...(window ?? {}) });
  }
  return { matched, unmatched };
}

function pricedLines(item: ItemSnapshot): ItemLine[] {
  return [
    ...item.implicits.map((line) => ({ ...line, group: line.group ?? "implicit" as const })),
    ...item.lines.map((line) => ({ ...line, group: line.group ?? "explicit" as const })),
  ];
}

export interface TradeQuery {
  query: {
    status: { option: "securable" };
    name?: string;
    type?: string;
    stats?: Array<{ type: "and"; filters: Array<{ id: string; value?: { min: number; max: number }; disabled: false }> }>;
    filters?: {
      type_filters: { filters: { rarity?: { option: string }; category?: { option: string } } };
    };
  };
  sort: { price: "asc" };
}

export function tradeSearchUrl(league: string, id: string): string {
  return `https://www.pathofexile.com/trade2/search/poe2/${encodeURIComponent(league)}/${encodeURIComponent(id)}`;
}

export function buildTradeQuery(item: ItemSnapshot, stats: StatEntry[], mode: "full" | "simple"): TradeQuery {
  const query: TradeQuery["query"] = {
    status: { option: "securable" },
    type: item.baseType || undefined,
  };
  if (item.rarity.toLowerCase() === "unique" && item.name) query.name = item.name;
  const rarity = item.rarity.toLowerCase();
  if (["normal", "magic", "rare", "unique"].includes(rarity)) {
    query.filters = { type_filters: { filters: { rarity: { option: rarity } } } };
  }
  if (mode === "full") {
    const { matched } = matchLines(pricedLines(item), stats);
    if (matched.length) {
      query.stats = [
        {
          type: "and",
          filters: matched.map((line) => ({
            id: line.id,
            disabled: false as const,
            ...(line.min != null && line.max != null ? { value: { min: line.min, max: line.max } } : {}),
          })),
        },
      ];
    }
  }
  return { query, sort: { price: "asc" } };
}
