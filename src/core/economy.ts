/** poe.ninja PoE 2 economy categories, in the order the site lists them. */
export const ECONOMY_CATEGORIES = [
  { id: "Currency", label: "Currency" },
  { id: "Fragments", label: "Fragments" },
  { id: "Abyss", label: "Abyssal bones" },
  { id: "UncutGems", label: "Uncut gems" },
  { id: "LineageSupportGems", label: "Lineage gems" },
  { id: "Essences", label: "Essences" },
  { id: "SoulCores", label: "Soul cores" },
  { id: "Idols", label: "Idols" },
  { id: "Runes", label: "Runes" },
  { id: "Ritual", label: "Omens" },
  { id: "Expedition", label: "Expedition" },
  { id: "Delirium", label: "Liquid emotions" },
  { id: "Breach", label: "Catalysts" },
  { id: "Verisium", label: "Verisium" },
] as const;

export type EconomyCategoryId = (typeof ECONOMY_CATEGORIES)[number]["id"];

/** Sent while Refresh all walks the categories one at a time. */
export interface EconomyRefreshStep {
  league: string;
  category: EconomyCategoryId;
  label: string;
  index: number;
  total: number;
  /** Present once that category has been saved. Empty while the request is still in flight. */
  snapshot: EconomySnapshot | null;
}

export interface EconomyCoin {
  name: string;
  icon: string | null;
}

export interface EconomyListing {
  id: string;
  name: string;
  icon: string | null;
  /** What one of this item is worth, in divine orbs. */
  divine: number;
  /** The same price in chaos orbs, when poe.ninja published a divine-to-chaos rate. */
  chaos: number | null;
  /** How much of this item was traded, measured in divine orbs. */
  volume: number | null;
  /** Recent price change, in percent. */
  change: number | null;
  /** Day-by-day change samples, oldest first. */
  trend: number[];
  /** The other currency in the busiest market for this item. */
  pair: string | null;
  /** How many of this item one of `pair` buys. Below 1 means the item costs more than one. */
  pairRate: number | null;
}

export interface EconomySnapshot {
  league: string;
  category: EconomyCategoryId;
  fetchedAt: string;
  /** Icons and names for divine, chaos, and the other currencies a value can be quoted in. */
  currencies: Record<string, EconomyCoin>;
  items: EconomyListing[];
}

/** One side pays, the other side receives. This is the trade poe.ninja shows in the Value column. */
export interface EconomyValue {
  payAmount: number;
  pay: EconomyCoin;
  receiveAmount: number;
  receive: EconomyCoin;
}

export function economyCategory(id: string): (typeof ECONOMY_CATEGORIES)[number] | null {
  return ECONOMY_CATEGORIES.find((entry) => entry.id === id) ?? null;
}

const ICON_HOST = "https://web.poecdn.com";

/** Item art lives on the game CDN. poe.ninja only stores the `/gen/image` path. */
export function economyIcon(image: unknown): string | null {
  if (typeof image !== "string" || !image) return null;
  if (image.startsWith("/gen/")) return `${ICON_HOST}${image}`;
  const hosted = image.match(/^https?:\/\/(?:www\.)?poe\.ninja(\/gen\/.+)$/);
  if (hosted) return `${ICON_HOST}${hosted[1]}`;
  if (image.startsWith("https://") || image.startsWith("http://")) return image;
  return null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? value as Record<string, unknown> : null;
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** 7989 becomes 8.0k. Smaller prices keep the usual two-to-four digits. */
export function formatEconomyAmount(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1000) {
    const scaled = value / 1000;
    const text = Math.abs(scaled) >= 10 ? scaled.toFixed(1).replace(/\.0$/, "") : scaled.toFixed(1);
    return `${text}k`;
  }
  const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : abs >= 1 ? 1 : 4;
  return value.toFixed(digits).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}

/**
 * The busiest exchange, written as what you give and what you get.
 * An expensive item reads as many orbs for one of it. A cheap one reads as one orb for several of it.
 */
export function economyValue(item: EconomyListing, currencies: Record<string, EconomyCoin> | undefined): EconomyValue | null {
  const book = currencies ?? {};
  const pair = item.pair ? book[item.pair] : undefined;
  const rate = item.pairRate;
  const receive = { name: item.name, icon: item.icon };
  if (pair && rate != null && rate > 0) {
    if (rate >= 1) return { payAmount: 1, pay: pair, receiveAmount: rate, receive };
    return { payAmount: 1 / rate, pay: pair, receiveAmount: 1, receive };
  }
  const divine = book.divine ?? { name: "Divine Orb", icon: null };
  if (!(item.divine > 0)) return null;
  return { payAmount: item.divine, pay: divine, receiveAmount: 1, receive };
}

/** Turns one poe.ninja exchange overview into the rows the Economy tab saves. */
export function parseEconomy(league: string, category: string, payload: unknown, fetchedAt: string): EconomySnapshot {
  const known = economyCategory(category);
  if (!known) throw new Error("That economy category is not on poe.ninja.");
  const body = record(payload) ?? {};
  const core = record(body.core) ?? {};
  const rates = record(core.rates) ?? {};
  const chaosPerDivine = finite(rates.chaos);
  const names = new Map<string, EconomyCoin>();
  const takeItems = (rows: unknown) => {
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      const item = record(row);
      const id = item?.id;
      const name = item?.name;
      if (typeof id !== "string" || typeof name !== "string" || !name) continue;
      names.set(id, { name, icon: economyIcon(item?.image) });
    }
  };
  takeItems(core.items);
  takeItems(body.items);
  const currencies: Record<string, EconomyCoin> = {};
  for (const [id, coin] of names) currencies[id] = coin;
  const items: EconomyListing[] = [];
  if (Array.isArray(body.lines)) {
    for (const row of body.lines) {
      const line = record(row);
      const id = line?.id;
      const divine = finite(line?.primaryValue);
      const meta = typeof id === "string" ? names.get(id) : undefined;
      if (typeof id !== "string" || !meta || divine == null) continue;
      const spark = record(line?.sparkline);
      const trend = Array.isArray(spark?.data)
        ? spark.data.filter((value): value is number => typeof value === "number" && Number.isFinite(value))
        : [];
      const pair = typeof line?.maxVolumeCurrency === "string" ? line.maxVolumeCurrency : null;
      items.push({
        id,
        name: meta.name,
        icon: meta.icon,
        divine,
        chaos: chaosPerDivine == null ? null : divine * chaosPerDivine,
        volume: finite(line?.volumePrimaryValue),
        change: finite(spark?.totalChange),
        trend,
        pair,
        pairRate: finite(line?.maxVolumeRate),
      });
    }
  }
  return { league, category: known.id, fetchedAt, currencies, items };
}
