import { equivalents, type Rates } from "./convert.js";
import { tradeQueryUrl } from "./link.js";
import { buildTradeQuery, matchLines, type StatEntry } from "./match.js";
import { findExchangePrice, ninjaCategory, parseExchange, type ExchangeOverview } from "./ninja.js";
import type { Pricer, PriceRequest } from "./pricer.js";
import type { ItemSnapshot, PriceQuote } from "../core/types.js";

export interface LivePricerOptions {
  fetchImpl?: typeof fetch;
  cookieHeader: () => string | null;
}

interface ListingPrice {
  id: string;
  amount: number;
  currency: string;
}

export function firstListedPrice<T extends { id: string }>(order: string[], listings: T[]): T | null {
  const rank = new Map(order.map((id, index) => [id, index]));
  const ranked = listings.filter((listing) => rank.has(listing.id));
  ranked.sort((left, right) => (rank.get(left.id) ?? 0) - (rank.get(right.id) ?? 0));
  return ranked[0] ?? null;
}

export async function loadTradeStats(fetchImpl: typeof fetch = fetch): Promise<StatEntry[]> {
  return loadStats(fetchImpl, null);
}

let statCache: { at: number; stats: StatEntry[] } | null = null;
const exchangeCache = new Map<string, { at: number; overview: ExchangeOverview }>();

function stopped(): Error {
  return new DOMException("The price check was stopped.", "AbortError");
}

async function readJson(response: Response): Promise<unknown> {
  if (response.status === 429) {
    const retry = Number(response.headers.get("retry-after") ?? "120");
    throw new Error(`Trade site asked us to wait ${retry}s`);
  }
  if (!response.ok) throw new Error(`Trade request failed (${response.status})`);
  return response.json();
}

async function tradeFetch(fetchImpl: typeof fetch, url: string, init: RequestInit, request: PriceRequest): Promise<Response> {
  if (request.signal?.aborted) throw stopped();
  await request.beforeRequest?.();
  if (request.signal?.aborted) throw stopped();
  const response = await fetchImpl(url, { ...init, signal: request.signal });
  request.noteResponse?.(response.headers);
  return response;
}

function collectStats(payload: unknown): StatEntry[] {
  const groups = Array.isArray(payload) ? payload : [];
  const stats: StatEntry[] = [];
  for (const group of groups) {
    if (!group || typeof group !== "object") continue;
    const entries = (group as { entries?: unknown }).entries;
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (!entry || typeof entry !== "object") continue;
      const id = (entry as { id?: unknown }).id;
      const text = (entry as { text?: unknown }).text;
      const entryType = (entry as { type?: unknown }).type;
      const groupType = (group as { id?: unknown }).id;
      const type = typeof entryType === "string" ? entryType : typeof groupType === "string" ? groupType : "";
      if (typeof id === "string" && typeof text === "string" && type) stats.push({ id, text, type });
    }
  }
  return stats;
}

async function loadStats(fetchImpl: typeof fetch, cookie: string | null, request?: PriceRequest): Promise<StatEntry[]> {
  if (statCache && Date.now() - statCache.at < 6 * 60 * 60 * 1000) return statCache.stats;
  const response = request
    ? await tradeFetch(fetchImpl, "https://www.pathofexile.com/api/trade2/data/stats", {
        headers: {
          Accept: "application/json",
          "User-Agent": "Reliquary/0.1 (personal stash ledger)",
          ...(cookie ? { Cookie: cookie } : {}),
        },
      }, request)
    : await fetchImpl("https://www.pathofexile.com/api/trade2/data/stats", {
        headers: {
          Accept: "application/json",
          "User-Agent": "Reliquary/0.1 (personal stash ledger)",
          ...(cookie ? { Cookie: cookie } : {}),
        },
      });
  const payload = await readJson(response);
  const groups = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object" && Array.isArray((payload as { result?: unknown }).result)
      ? (payload as { result: unknown[] }).result
      : [];
  const stats = collectStats(groups);
  statCache = { at: Date.now(), stats };
  return stats;
}

function listingPrice(entry: unknown): ListingPrice | null {
  if (!entry || typeof entry !== "object") return null;
  const id = (entry as { id?: unknown }).id;
  const listing = (entry as { listing?: { price?: { amount?: number; currency?: string } } }).listing;
  const amount = listing?.price?.amount;
  const currency = listing?.price?.currency;
  if (typeof id !== "string" || typeof amount !== "number" || typeof currency !== "string") return null;
  return { id, amount, currency };
}

async function searchTrade(
  fetchImpl: typeof fetch,
  league: string,
  body: unknown,
  cookie: string,
  request: PriceRequest,
): Promise<{ count: number; price: ListingPrice | null; id?: string; headers: Headers }> {
  const search = await tradeFetch(
    fetchImpl,
    `https://www.pathofexile.com/api/trade2/search/poe2/${encodeURIComponent(league)}`,
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Cookie: cookie,
        "User-Agent": "Reliquary/0.1 (personal stash ledger)",
      },
      body: JSON.stringify(body),
    },
    request,
  );
  const payload = (await readJson(search)) as { id?: string; result?: string[]; total?: number };
  const ids = (payload.result ?? []).slice(0, 10);
  if (!payload.id || !ids.length) return { count: payload.total ?? 0, price: null, id: payload.id, headers: search.headers };
  const fetched = await tradeFetch(
    fetchImpl,
    `https://www.pathofexile.com/api/trade2/fetch/${ids.join(",")}?query=${encodeURIComponent(payload.id)}`,
    {
      headers: {
        Accept: "application/json",
        Cookie: cookie,
        "User-Agent": "Reliquary/0.1 (personal stash ledger)",
      },
    },
    request,
  );
  const result = (await readJson(fetched)) as { result?: unknown[] };
  const prices = (result.result ?? []).map(listingPrice).filter((price): price is ListingPrice => price != null);
  return { count: payload.total ?? prices.length, price: firstListedPrice(ids, prices), id: payload.id, headers: fetched.headers };
}

const NINJA_HEADERS = {
  Accept: "application/json",
  "User-Agent": "Reliquary/0.1 (personal stash ledger)",
};

async function loadExchange(fetchImpl: typeof fetch, league: string, type: string): Promise<ExchangeOverview> {
  const key = `${league}\n${type}`;
  const cached = exchangeCache.get(key);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.overview;
  const response = await fetchImpl(
    `https://poe.ninja/poe2/api/economy/exchange/current/overview?league=${encodeURIComponent(league)}&type=${encodeURIComponent(type)}`,
    { headers: NINJA_HEADERS },
  );
  if (!response.ok) throw new Error("poe.ninja did not return a price");
  const overview = parseExchange(await response.json());
  exchangeCache.set(key, { at: Date.now(), overview });
  return overview;
}

async function ninjaQuote(fetchImpl: typeof fetch, item: ItemSnapshot, request: PriceRequest): Promise<PriceQuote | null> {
  const first = ninjaCategory(item);
  if (!first) return null;
  const order = first === "Currency" ? [first] : [first, "Currency"];
  let rates: Rates = { chaosPerDivine: null, chaosPerExalted: null };
  for (const type of order) {
    let overview;
    try {
      overview = await loadExchange(fetchImpl, request.league, type);
    } catch {
      continue;
    }
    rates = overview.rates;
    const found = findExchangePrice(overview, item.baseType) ?? findExchangePrice(overview, item.name);
    if (!found) continue;
    const stack = Math.max(1, item.stackSize);
    const amount = found.divine * stack;
    return {
      priceKey: item.priceKey,
      source: "ninja",
      strategy: request.strategy,
      amount,
      currency: overview.primary,
      unitAmount: found.divine,
      ...equivalents(amount, overview.primary, rates),
      confidence: "high",
      listingCount: 1,
      linesUsed: [],
      linesSkipped: item.lines.map((line) => line.text),
      pricedAt: new Date().toISOString(),
      note: "poe.ninja exchange price, in divine orbs per item.",
    };
  }
  return null;
}

export function livePricer(options: LivePricerOptions): Pricer {
  const fetchImpl = options.fetchImpl ?? fetch;
  return {
    async price(item: ItemSnapshot, request: PriceRequest): Promise<PriceQuote> {
      const unique = item.rarity.toLowerCase() === "unique";
      if (!unique && request.strategy === "ninja") {
        const listed = await ninjaQuote(fetchImpl, item, request);
        if (listed) return listed;
      }
      const full = !unique && (request.strategy === "trade_full" || (request.strategy === "ninja" && (item.lines.length > 0 || item.implicits.length > 0)));
      const strategy = full ? "trade_full" : request.strategy === "trade_simple" || request.strategy === "ninja" ? "trade_simple" : request.strategy;
      const rates = await loadExchange(fetchImpl, request.league, "Currency")
        .then((overview) => overview.rates)
        .catch(() => ({ chaosPerDivine: null, chaosPerExalted: null }));
      const cookie = options.cookieHeader();
      if (!request.authed || !cookie) throw new Error("Sign in to the trade site before pricing items with mods.");
      const stats = await loadStats(fetchImpl, cookie, request);
      if (!stats.length) throw new Error("Could not load the trade stat list.");
      const compared = matchLines(
        [
          ...item.implicits.map((line) => ({ ...line, group: line.group ?? ("implicit" as const) })),
          ...item.lines.map((line) => ({ ...line, group: line.group ?? ("explicit" as const) })),
        ],
        stats,
      );
      const query = buildTradeQuery(item, stats, full ? "full" : "simple");
      const tradeUrl = await tradeQueryUrl(request.league, query.query);
      const found = await searchTrade(fetchImpl, request.league, query, cookie, request);
      if (!found.price) {
        const searched = compared.matched.length;
        const skipped = compared.unmatched.length ? ` Skipped ${compared.unmatched.length} unmatched lines.` : "";
        if (!found.count) throw new Error(full ? `No listings in ${request.league}. Searched ${searched} lines.${skipped}` : `No listings in ${request.league}.`);
        throw new Error(`Found ${found.count} listings in ${request.league}, but none had a price.`);
      }
      const stack = item.icon === "currency" ? Math.max(1, item.stackSize) : 1;
      const amount = found.price.amount * stack;
      const converted = equivalents(amount, found.price.currency, rates);
      return {
        priceKey: item.priceKey,
        source: "trade2",
        strategy,
        amount,
        currency: found.price.currency,
        unitAmount: found.price.amount,
        ...converted,
        confidence: full && compared.unmatched.length === 0 && compared.matched.length > 0 ? "medium" : "low",
        listingCount: found.count,
        tradeUrl,
        linesUsed: full ? compared.matched.map((line) => line.text) : [],
        linesSkipped: full ? compared.unmatched : [],
        pricedAt: new Date().toISOString(),
        note: "Lowest current listing. Not a sold price.",
      };
    },
  };
}
