export type EconomyKind = "exchange" | "stash";

export interface EconomyCategory {
  id: string;
  label: string;
  kind: EconomyKind;
}

/** Seed list used until a refresh discovers the live poe.ninja categories. */
export const ECONOMY_CATEGORIES: EconomyCategory[] = [
  { id: "Currency", label: "Currency", kind: "exchange" },
  { id: "Fragments", label: "Fragments", kind: "exchange" },
  { id: "Abyss", label: "Abyssal bones", kind: "exchange" },
  { id: "UncutGems", label: "Uncut gems", kind: "exchange" },
  { id: "LineageSupportGems", label: "Lineage gems", kind: "exchange" },
  { id: "Essences", label: "Essences", kind: "exchange" },
  { id: "SoulCores", label: "Soul cores", kind: "exchange" },
  { id: "Idols", label: "Idols", kind: "exchange" },
  { id: "Runes", label: "Runes", kind: "exchange" },
  { id: "Ritual", label: "Omens", kind: "exchange" },
  { id: "Expedition", label: "Expedition", kind: "exchange" },
  { id: "Delirium", label: "Liquid emotions", kind: "exchange" },
  { id: "Breach", label: "Catalysts", kind: "exchange" },
  { id: "Verisium", label: "Verisium", kind: "exchange" },
  { id: "Forgemarks", label: "Forgemarks & Bloodmarks", kind: "exchange" },
  { id: "UniqueWeapons", label: "Unique weapons", kind: "stash" },
  { id: "UniqueArmours", label: "Unique armours", kind: "stash" },
  { id: "UniqueAccessories", label: "Unique accessories", kind: "stash" },
  { id: "UniqueFlasks", label: "Unique flasks", kind: "stash" },
  { id: "UniqueCharms", label: "Unique charms", kind: "stash" },
  { id: "UniqueJewels", label: "Unique jewels", kind: "stash" },
  { id: "UniqueSanctumRelics", label: "Unique relics", kind: "stash" },
  { id: "UniqueTablets", label: "Unique tablets", kind: "stash" },
  { id: "PrecursorTablets", label: "Precursor tablets", kind: "stash" },
];

/** Extra type names probed on refresh in case poe.ninja adds a category. */
export const ECONOMY_PROBE_IDS = [
  ...ECONOMY_CATEGORIES.map((entry) => entry.id),
  "SkillGems",
  "Vaal",
  "Omens",
  "Tablets",
  "Waystones",
  "UniqueMaps",
  "UniqueRelics",
];

export type EconomyCategoryId = string;

export const ECONOMY_ALL = "All";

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

/** Whether a full price refresh is running, and the last category step if one has started. */
export interface EconomyRefreshProgress {
  running: boolean;
  step: EconomyRefreshStep | null;
}

/** Button text for Refresh all: the opening count, then the current category. */
export function economyRefreshAllLabel(step: EconomyRefreshStep | null | undefined): string {
  if (!step) return `1/${ECONOMY_CATEGORIES.length}`;
  return `${step.label} ${step.index + 1}/${step.total}`;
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
  baseType?: string | null;
  corrupted?: boolean | null;
  category?: string;
}

export interface EconomyRates {
  /** How many exalted orbs one divine orb buys. */
  exalted: number | null;
  /** How many chaos orbs one divine orb buys. */
  chaos: number | null;
}

export interface EconomySnapshot {
  league: string;
  category: EconomyCategoryId;
  fetchedAt: string;
  kind?: EconomyKind;
  /** Icons and names for divine, chaos, and the other currencies a value can be quoted in. */
  currencies: Record<string, EconomyCoin>;
  items: EconomyListing[];
  /** Divine-primary conversion rates from this overview, when poe.ninja published them. */
  rates?: EconomyRates;
}

/** One side pays, the other side receives. This is the trade poe.ninja shows in the Value column. */
export interface EconomyValue {
  payAmount: number;
  pay: EconomyCoin;
  receiveAmount: number;
  receive: EconomyCoin;
}

export function economyCategory(id: string, categories: EconomyCategory[] = ECONOMY_CATEGORIES): EconomyCategory | null {
  return categories.find((entry) => entry.id === id) ?? ECONOMY_CATEGORIES.find((entry) => entry.id === id) ?? null;
}

export function economyLabel(id: string, categories: EconomyCategory[] = ECONOMY_CATEGORIES): string {
  if (id === ECONOMY_ALL) return "All categories";
  return economyCategory(id, categories)?.label ?? id.replace(/([a-z])([A-Z])/g, "$1 $2");
}

export function economyKind(id: string, categories: EconomyCategory[] = ECONOMY_CATEGORIES): EconomyKind {
  return economyCategory(id, categories)?.kind ?? (id.startsWith("Unique") || id === "PrecursorTablets" ? "stash" : "exchange");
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

function trendOf(spark: Record<string, unknown> | null): number[] {
  return Array.isArray(spark?.data)
    ? spark.data.filter((value): value is number => typeof value === "number" && Number.isFinite(value))
    : [];
}

function parseStashLines(body: Record<string, unknown>, chaosPerDivine: number | null, category: string): EconomyListing[] {
  const items: EconomyListing[] = [];
  if (!Array.isArray(body.lines)) return items;
  for (const row of body.lines) {
    const line = record(row);
    const name = typeof line?.name === "string" ? line.name : "";
    const divine = finite(line?.primaryValue);
    if (!name || divine == null) continue;
    const spark = record(line?.sparkLine) ?? record(line?.sparkline);
    items.push({
      id: String(line?.itemId ?? line?.detailsId ?? line?.id ?? name),
      name,
      icon: economyIcon(line?.icon),
      divine,
      chaos: chaosPerDivine == null ? null : divine * chaosPerDivine,
      volume: finite(line?.listingCount),
      change: finite(spark?.totalChange),
      trend: trendOf(spark),
      pair: null,
      pairRate: null,
      baseType: typeof line?.baseType === "string" ? line.baseType : null,
      corrupted: line?.corrupted === true,
      category,
    });
  }
  return items;
}

/** Turns one poe.ninja overview into the rows the Economy tab saves. */
export function parseEconomy(league: string, category: string, payload: unknown, fetchedAt: string, kind?: EconomyKind): EconomySnapshot {
  if (!category.trim()) throw new Error("That economy category is not on poe.ninja.");
  const body = record(payload) ?? {};
  const core = record(body.core) ?? {};
  const rates = record(core.rates) ?? {};
  const primary = typeof core.primary === "string" && core.primary ? core.primary.toLowerCase() : "divine";
  const chaosPerDivine = finite(rates.chaos);
  const exaltedPerDivine = primary === "divine" ? finite(rates.exalted) : null;
  const savedRates: EconomyRates = {
    exalted: exaltedPerDivine,
    chaos: primary === "divine" ? chaosPerDivine : null,
  };
  const names = new Map<string, EconomyCoin>();
  const takeItems = (rows: unknown) => {
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      const item = record(row);
      const id = item?.id;
      const name = item?.name;
      if ((typeof id !== "string" && typeof id !== "number") || typeof name !== "string" || !name) continue;
      names.set(String(id), { name, icon: economyIcon(item?.image) });
    }
  };
  takeItems(core.items);
  takeItems(body.items);
  const currencies: Record<string, EconomyCoin> = {};
  for (const [id, coin] of names) currencies[id] = coin;
  const firstLine = Array.isArray(body.lines) ? record(body.lines[0]) : null;
  const resolvedKind = kind ?? economyKind(category);
  const stashLike = resolvedKind === "stash" || Boolean(firstLine?.name && firstLine.primaryValue != null);
  const items: EconomyListing[] = [];
  if (stashLike) {
    items.push(...parseStashLines(body, chaosPerDivine, category));
  } else if (Array.isArray(body.lines)) {
    for (const row of body.lines) {
      const line = record(row);
      const id = line?.id;
      const divine = finite(line?.primaryValue);
      const meta = typeof id === "string" || typeof id === "number" ? names.get(String(id)) : undefined;
      if ((typeof id !== "string" && typeof id !== "number") || !meta || divine == null) continue;
      const spark = record(line?.sparkline) ?? record(line?.sparkLine);
      const pair = typeof line?.maxVolumeCurrency === "string" ? line.maxVolumeCurrency : null;
      items.push({
        id: String(id),
        name: meta.name,
        icon: meta.icon,
        divine,
        chaos: chaosPerDivine == null ? null : divine * chaosPerDivine,
        volume: finite(line?.volumePrimaryValue),
        change: finite(spark?.totalChange),
        trend: trendOf(spark),
        pair,
        pairRate: finite(line?.maxVolumeRate),
        category,
      });
    }
  }
  return { league, category, fetchedAt, kind: stashLike ? "stash" : "exchange", currencies, items, rates: savedRates };
}

function listingRate(snapshot: EconomySnapshot, id: string, name: string): number | null {
  const listing = snapshot.items.find((item) => item.id === id || item.name.trim().toLowerCase() === name);
  // primaryValue is stored as divine only when that orb is cheaper than one divine.
  if (!listing || !(listing.divine > 0) || listing.divine >= 1) return null;
  return 1 / listing.divine;
}

/** Fill missing Currency conversion rates from the saved Currency listings, without changing item prices. */
export function withSavedCurrencyRates(snapshot: EconomySnapshot): EconomySnapshot {
  if (snapshot.category !== "Currency") return snapshot;
  const exalted = snapshot.rates?.exalted ?? listingRate(snapshot, "exalted", "exalted orb");
  const chaos = snapshot.rates?.chaos ?? listingRate(snapshot, "chaos", "chaos orb");
  if (snapshot.rates?.exalted === exalted && snapshot.rates?.chaos === chaos) return snapshot;
  return { ...snapshot, rates: { exalted, chaos } };
}

export function leagueCurrencyRates(snapshots: EconomySnapshot[]): { exaltedPerDivine: number | null; chaosPerDivine: number | null } {
  const currency = snapshots.find((snapshot) => snapshot.category === "Currency");
  const filled = currency ? withSavedCurrencyRates(currency) : null;
  return {
    exaltedPerDivine: filled?.rates?.exalted ?? null,
    chaosPerDivine: filled?.rates?.chaos ?? null,
  };
}
