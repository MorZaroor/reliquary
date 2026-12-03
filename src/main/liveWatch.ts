import { describeListing, liveMessagesFromWire, liveNewIds, parseTradeSearchUrl, splitLiveBurst, type LiveListing, type ParsedTradeSearch } from "../core/liveSearch.js";
import type { LiveHit, LiveSearch, LiveStatus } from "../core/types.js";
import { decodeTradeQuery } from "../pricing/link.js";
import { closeLiveBrowserSocketFor, watchTradeLivePage } from "./liveBrowserSocket.js";
import { acquireTrade, tradeGateFetch } from "./tradeGate.js";

interface WatchOptions {
  searches: LiveSearch[];
  cookie: string | null;
  onHit: (hit: LiveHit) => void;
  onStatus: (status: LiveStatus) => void;
}

const BROWSER_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const HEADERS = {
  Accept: "application/json",
  "User-Agent": BROWSER_UA,
};

export async function requestHideoutTravel(token: string, cookie: string): Promise<void> {
  if (!token || token.length > 8000) throw new Error("That listing has no hideout token.");
  const response = await tradeGateFetch("https://www.pathofexile.com/api/trade2/whisper", {
    method: "POST",
    headers: {
      ...HEADERS,
      "Content-Type": "application/json",
      Cookie: cookie,
      Origin: "https://www.pathofexile.com",
      Referer: "https://www.pathofexile.com/trade2",
      "X-Requested-With": "XMLHttpRequest",
    },
    body: JSON.stringify({ token }),
  });
  if (response.status === 429) {
    const retry = response.headers.get("retry-after") ?? "60";
    throw new Error(`Trade site asked us to wait ${retry}s`);
  }
  if (!response.ok) throw new Error(`Hideout travel was refused (${response.status}).`);
}

interface LiveSession {
  search: LiveSearch;
  league: string;
  queryId: string;
  cookie: string;
  autoFetched: number;
  seen: Set<string>;
  paused: boolean;
}

export interface LiveWatchControl {
  stop: () => void;
  clear: (searchId: string) => void;
  force: (searchId: string, listingId: string) => Promise<LiveHit>;
}

function isMarketSnapshot(message: unknown): boolean {
  if (!message || typeof message !== "object" || Array.isArray(message)) return false;
  const body = message as { new?: unknown; result?: unknown };
  return !body.new && Array.isArray(body.result) && body.result.length > 30;
}

function isAuthFailure(message: unknown): boolean {
  return Boolean(message && typeof message === "object" && !Array.isArray(message) && (message as { auth?: unknown }).auth === false);
}

function frameSummary(messages: unknown[]): string {
  if (!messages.length) return "unreadable message";
  return messages.map((message) => {
    if (Array.isArray(message)) return `list ${message.length}`;
    if (!message || typeof message !== "object") return typeof message;
    const body = message as { result?: unknown; count?: unknown; new?: unknown };
    const parts: string[] = [];
    if (typeof body.count === "number") parts.push(`${body.count} already listed`);
    if (typeof body.result === "string") parts.push(/^[a-f0-9]{32,}$/i.test(body.result) ? "listing" : "waiting");
    else if (Array.isArray(body.result)) parts.push(`${body.result.length} listings`);
    if (Array.isArray(body.new)) parts.push(`${body.new.length} new`);
    if (!parts.length) {
      const keys = Object.keys(body);
      parts.push(keys.length ? keys.join(",") : "empty");
    }
    return parts.join(" · ");
  }).join(" · ");
}

function listingIdOf(entry: unknown): string | null {
  if (!entry || typeof entry !== "object") return null;
  const id = (entry as { id?: unknown }).id;
  return typeof id === "string" && id ? id : null;
}

function unfetchedHit(search: LiveSearch, listingId: string): LiveHit {
  return {
    id: `${search.id}-${listingId}`,
    searchId: search.id,
    searchName: search.name,
    listingId,
    itemName: listingId,
    price: "—",
    ilvl: null,
    lines: [],
    token: null,
    fetched: false,
    at: new Date().toISOString(),
  };
}

function fetchedHit(search: LiveSearch, listingId: string, listing: LiveListing): LiveHit {
  return {
    id: `${search.id}-${listingId}`,
    searchId: search.id,
    searchName: search.name,
    listingId,
    itemName: listing.name,
    price: listing.price,
    ilvl: listing.ilvl,
    lines: listing.lines,
    token: listing.token,
    fetched: true,
    at: new Date().toISOString(),
  };
}

export function watchLiveSearches(options: WatchOptions): LiveWatchControl {
  let stopped = false;
  const searchKeys = new Set<string>();
  const sessions = new Map<string, LiveSession>();

  const stop = () => {
    stopped = true;
    for (const session of sessions.values()) session.paused = true;
    for (const key of searchKeys) closeLiveBrowserSocketFor(key);
    searchKeys.clear();
    sessions.clear();
    for (const search of options.searches) options.onStatus({ searchId: search.id, status: "stopped" });
  };

  void (async () => {
    if (!options.cookie) {
      for (const search of options.searches) {
        options.onStatus({ searchId: search.id, status: "error", detail: "Sign in to the trade site first." });
      }
      return;
    }
    const cookie = options.cookie;
    for (const [index, search] of options.searches.entries()) {
      if (stopped) return;
      if (index > 0) await new Promise((resolve) => setTimeout(resolve, 300));
      options.onStatus({ searchId: search.id, status: "connecting" });
      try {
        const link = parseTradeSearchUrl(search.url);
        if (!link) throw new Error("That is not a trade2 search link.");
        const queryId = await liveSearchId(link, cookie);
        if (stopped) return;
        const session: LiveSession = {
          search,
          league: link.league,
          queryId,
          cookie,
          autoFetched: 0,
          seen: new Set<string>(),
          paused: false,
        };
        sessions.set(search.id, session);
        await openSocket(session);
      } catch (error) {
        if (stopped) return;
        options.onStatus({
          searchId: search.id,
          status: "error",
          detail: error instanceof Error ? error.message : "The live search did not start.",
        });
      }
    }
  })();

  async function liveSearchId(link: ParsedTradeSearch, cookie: string): Promise<string> {
    if (!link.queryToken) return link.token;
    const query = await decodeTradeQuery(link.token);
    const response = await tradeGateFetch(
      `https://www.pathofexile.com/api/trade2/search/poe2/${encodeURIComponent(link.league)}`,
      {
        method: "POST",
        headers: {
          ...HEADERS,
          "Content-Type": "application/json",
          Cookie: cookie,
          Origin: "https://www.pathofexile.com",
          "X-Requested-With": "XMLHttpRequest",
        },
        body: JSON.stringify({ query, sort: { price: "asc" } }),
      },
    );
    if (response.status === 429) {
      const retry = response.headers.get("retry-after") ?? "60";
      throw new Error(`Trade site asked us to wait ${retry}s`);
    }
    if (!response.ok) throw new Error(`Trade search did not start (${response.status}).`);
    const body = (await response.json()) as { id?: string };
    if (!body.id) throw new Error("Trade did not return a live search.");
    return body.id;
  }

  async function openSocket(session: LiveSession) {
    const searchKey = session.search.id;
    searchKeys.add(searchKey);
    const wsUrl = `wss://www.pathofexile.com/api/trade2/live/poe2/${encodeURIComponent(session.league)}/${encodeURIComponent(session.queryId)}`;
    await watchTradeLivePage(searchKey, session.cookie, wsUrl, {
      onOpen: (openedId) => {
        if (openedId) session.queryId = openedId;
        options.onStatus({
          searchId: session.search.id,
          status: "live",
          detail: `One live socket · auto-fetch ${Math.max(0, session.search.fetchLimit ?? 10)}`,
        });
      },
      onMessage: (text) => {
        if (stopped) return;
        const messages = liveMessagesFromWire(text);
        const ids: string[] = [];
        const snapshot: string[] = [];
        for (const body of messages) {
          if (isAuthFailure(body)) {
            session.paused = true;
            options.onStatus({
              searchId: session.search.id,
              status: "error",
              detail: "Trade sign-in expired. Sign in under Settings, then Watch again.",
            });
            return;
          }
          if (isMarketSnapshot(body)) snapshot.push(...liveNewIds(body));
          else ids.push(...liveNewIds(body));
        }
        if (!ids.length && snapshot.length) {
          const unseen = snapshot.filter((id) => !session.seen.has(id));
          if (session.seen.size === 0) {
            for (const id of snapshot) session.seen.add(id);
            options.onStatus({
              searchId: session.search.id,
              status: "live",
              detail: `Watching · ${snapshot.length} already listed`,
            });
            return;
          }
          ids.push(...unseen);
        }
        if (!ids.length) {
          if (!session.paused) {
            const detail = frameSummary(messages);
            console.log(`[live] ${session.search.name} ${detail}`);
            options.onStatus({
              searchId: session.search.id,
              status: "live",
              detail: `Connected · ${detail}`,
            });
          }
          return;
        }
        if (session.paused) return;
        options.onStatus({
          searchId: session.search.id,
          status: "live",
          detail: `${ids.length} new`,
        });
        console.log(`[live] ${session.search.name} new=${ids.length}`);
        void noteIds(session, ids);
      },
      onError: (detail) => {
        if (!stopped) options.onStatus({ searchId: session.search.id, status: "error", detail });
      },
      onClose: (code) => {
        if (!stopped) {
          options.onStatus({
            searchId: session.search.id,
            status: "error",
            detail: code ? `The live search disconnected (${code}).` : "The live search disconnected.",
          });
        }
        closeLiveBrowserSocketFor(searchKey);
        searchKeys.delete(searchKey);
      },
    });
  }

  async function noteIds(session: LiveSession, ids: string[]) {
    const limit = session.paused ? 0 : Math.max(0, session.search.fetchLimit ?? 10);
    const { fresh, auto, held } = splitLiveBurst(ids, session.seen, session.autoFetched, limit);
    if (!fresh.length || stopped) return;
    for (const id of fresh) session.seen.add(id);
    for (const id of held) options.onHit(unfetchedHit(session.search, id));
    if (!auto.length) return;
    session.autoFetched += auto.length;
    for (let offset = 0; offset < auto.length && !stopped && !session.paused; offset += 10) {
      const slice = auto.slice(offset, offset + 10);
      try {
        const hits = await loadItems(session, slice);
        if (stopped) return;
        for (const hit of hits) options.onHit(hit);
      } catch (error) {
        session.paused = true;
        for (const id of auto.slice(offset)) options.onHit(unfetchedHit(session.search, id));
        options.onStatus({
          searchId: session.search.id,
          status: "error",
          detail: error instanceof Error ? error.message : "Could not load a new listing.",
        });
      }
    }
  }

  async function loadItems(session: LiveSession, ids: string[]): Promise<LiveHit[]> {
    const chunk = ids.slice(0, 10);
    await acquireTrade();
    const response = await tradeGateFetch(
      `https://www.pathofexile.com/api/trade2/fetch/${chunk.join(",")}?query=${encodeURIComponent(session.queryId)}`,
      {
        headers: {
          ...HEADERS,
          Cookie: session.cookie,
          Referer: `https://www.pathofexile.com/trade2/search/poe2/${encodeURIComponent(session.league)}/${encodeURIComponent(session.queryId)}/live`,
          Origin: "https://www.pathofexile.com",
          "X-Requested-With": "XMLHttpRequest",
        },
      },
    );
    if (response.status === 429) {
      const retry = response.headers.get("retry-after") ?? "60";
      throw new Error(`Trade site asked us to wait ${retry}s`);
    }
    if (!response.ok) throw new Error(`Could not read the new listing (${response.status}).`);
    const payload = (await response.json()) as { result?: unknown[] };
    const byId = new Map<string, LiveListing>();
    for (const entry of payload.result ?? []) {
      const listingId = listingIdOf(entry);
      const listing = describeListing(entry);
      if (listingId && listing) byId.set(listingId, listing);
    }
    return chunk.map((listingId) => {
      const listing = byId.get(listingId);
      return listing ? fetchedHit(session.search, listingId, listing) : unfetchedHit(session.search, listingId);
    });
  }

  return {
    stop,
    clear(searchId: string) {
      const session = sessions.get(searchId);
      if (session) session.autoFetched = 0;
    },
    async force(searchId: string, listingId: string) {
      const session = sessions.get(searchId);
      if (!session || stopped) throw new Error("That live search is not running.");
      const hits = await loadItems(session, [listingId]);
      const hit = hits.find((row) => row.listingId === listingId && row.fetched);
      if (!hit) throw new Error("Trade returned no item for that listing.");
      options.onHit(hit);
      return hit;
    },
  };
}
