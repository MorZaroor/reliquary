export interface ParsedTradeSearch {
  league: string;
  token: string;
  queryToken: boolean;
}

export interface LiveListing {
  name: string;
  price: string;
  token: string | null;
  ilvl: number | null;
  lines: string[];
}

export function parseTradeSearchUrl(input: string): ParsedTradeSearch | null {
  let parsed: URL;
  try {
    parsed = new URL(input.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.hostname !== "www.pathofexile.com") return null;
  let parts = parsed.pathname.split("/").filter(Boolean);
  if (parts.at(-1) === "live") parts = parts.slice(0, -1);
  if (parts.length < 5 || parts[0] !== "trade2" || parts[1] !== "search" || parts[2] !== "poe2") return null;
  const league = decodeURIComponent(parts[3]);
  const token = decodeURIComponent(parts[4]);
  if (!league || !token) return null;
  const queryToken = token.startsWith("H4sI") || token.length > 80;
  return { league, token, queryToken };
}

function priceLabel(price: unknown): string | null {
  if (!price || typeof price !== "object") return null;
  const row = price as Record<string, unknown>;
  const amount = row.amount;
  if (typeof amount !== "number") return null;
  let currency = row.currency ?? row.type;
  if (currency && typeof currency === "object") {
    const nested = currency as Record<string, unknown>;
    currency = nested.id ?? nested.name ?? nested.text;
  }
  if (typeof currency !== "string" || !currency) return null;
  return `${amount} ${currency}`;
}

function itemLabel(item: { name?: string; typeLine?: string } | undefined): string {
  const name = item?.name?.trim() ?? "";
  const typeLine = item?.typeLine?.trim() ?? "";
  if (name && typeLine && name !== typeLine) return `${name} · ${typeLine}`;
  return name || typeLine || "";
}

const MOD_KEYS = [
  "enchantMods",
  "runeMods",
  "implicitMods",
  "explicitMods",
  "craftedMods",
  "fracturedMods",
  "desecratedMods",
  "mutatedMods",
] as const;

function propertyLine(row: unknown): string | null {
  if (!row || typeof row !== "object") return null;
  const name = typeof (row as { name?: unknown }).name === "string" ? (row as { name: string }).name : "";
  const values = Array.isArray((row as { values?: unknown }).values)
    ? (row as { values: unknown[] }).values
        .map((entry) => (Array.isArray(entry) ? String(entry[0] ?? "") : ""))
        .filter(Boolean)
    : [];
  if (!name) return values.join(", ") || null;
  let index = 0;
  const filled = name.replace(/%/g, () => values[index++] ?? "").trim();
  return filled || null;
}

function itemLines(item: Record<string, unknown> | undefined): string[] {
  if (!item) return [];
  const lines: string[] = [];
  for (const key of ["properties", "requirements"] as const) {
    const rows = item[key];
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      const line = propertyLine(row);
      if (line) lines.push(line);
    }
  }
  for (const key of MOD_KEYS) {
    const rows = item[key];
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      if (typeof row === "string" && row.trim()) lines.push(row.trim());
    }
  }
  return lines;
}

export function describeListing(entry: unknown): LiveListing | null {
  if (!entry || typeof entry !== "object") return null;
  const item = (entry as { item?: Record<string, unknown> }).item;
  const listing = (entry as {
    listing?: {
      price?: unknown;
      hideout_token?: string;
      hideoutToken?: string;
    };
  }).listing;
  const label = itemLabel(item as { name?: string; typeLine?: string } | undefined);
  if (!label) return null;
  const price = priceLabel(listing?.price) ?? "—";
  const hideout = listing?.hideout_token ?? listing?.hideoutToken;
  const token = typeof hideout === "string" && hideout.length > 0 ? hideout : null;
  const ilvl = typeof item?.ilvl === "number" ? item.ilvl : null;
  return { name: label, price, token, ilvl, lines: itemLines(item) };
}

/** Ids from a live-socket frame. A string `result` is the sync token, not a listing. */
export function liveNewIds(message: unknown): string[] {
  if (typeof message === "string") {
    try {
      return liveNewIds(JSON.parse(message));
    } catch {
      return [];
    }
  }
  if (Array.isArray(message)) return idsFromList(message);
  if (!message || typeof message !== "object") return [];
  const body = message as { new?: unknown; result?: unknown };
  const fresh = typeof body.new === "string" && body.new ? [body.new] : idsFromList(body.new);
  if (fresh.length) return fresh;
  if (Array.isArray(body.result)) return idsFromList(body.result);
  if (typeof body.result === "string" && /^[a-f0-9]{32,}$/i.test(body.result)) return [body.result];
  return [];
}

function idsFromList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry) => {
      if (typeof entry === "string") return entry;
      if (entry && typeof entry === "object" && typeof (entry as { id?: unknown }).id === "string") {
        return (entry as { id: string }).id;
      }
      return null;
    })
    .filter((id): id is string => Boolean(id));
}

export function liveListingIds(message: unknown): string[] {
  if (typeof message === "string") {
    try {
      return liveListingIds(JSON.parse(message));
    } catch {
      return [];
    }
  }
  if (Array.isArray(message)) return idsFromList(message);
  if (!message || typeof message !== "object") return [];
  const body = message as Record<string, unknown>;
  for (const key of ["new", "New", "result", "added", "ids", "items"]) {
    const value = body[key];
    if (typeof value === "string" && value) return [value];
    const ids = idsFromList(value);
    if (ids.length) return ids;
  }
  return [];
}

export function liveMessagesFromWire(text: string): unknown[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return [JSON.parse(trimmed)];
    } catch {
      // Fall through and pull out any JSON object embedded in the frame.
    }
  }
  const objects: unknown[] = [];
  let i = 0;
  while (i < trimmed.length) {
    const start = trimmed.indexOf("{", i);
    if (start < 0) break;
    let depth = 0;
    let parsed = false;
    for (let j = start; j < trimmed.length; j++) {
      const ch = trimmed[j];
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          try {
            objects.push(JSON.parse(trimmed.slice(start, j + 1)));
          } catch {
            // skip malformed chunk
          }
          i = j + 1;
          parsed = true;
          break;
        }
      }
    }
    if (!parsed) break;
  }
  if (!objects.length) {
    try {
      objects.push(JSON.parse(trimmed));
    } catch {
      // not json
    }
  }
  return objects;
}

/** Split a burst into ids to fetch now and ids to leave as listing ids. */
export function splitLiveBurst(
  ids: string[],
  seen: ReadonlySet<string>,
  autoFetched: number,
  limit: number,
): { fresh: string[]; auto: string[]; held: string[] } {
  const fresh: string[] = [];
  const known = new Set(seen);
  for (const id of ids) {
    if (!id || known.has(id)) continue;
    known.add(id);
    fresh.push(id);
  }
  const room = Math.max(0, limit) - Math.max(0, autoFetched);
  const take = Math.max(0, room);
  return { fresh, auto: fresh.slice(0, take), held: fresh.slice(take) };
}
