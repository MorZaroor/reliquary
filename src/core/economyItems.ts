/** In-game text for an economy item, the same lines a tooltip shows. */
export interface EconomyItemInfo {
  description: string | null;
  directions: string | null;
  flavour: string | null;
  stackSize: number | null;
  itemClass: string;
  support: string | null;
  implicits: string[];
  effects: Array<{ slot: string; lines: string[] }>;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? value as Record<string, unknown> : null;
}

/** Turns `[Tag|Shown words]` markup into the words the game displays. */
export function cleanItemText(line: string): string {
  return line.replace(/\[([^|\]]+)(?:\|([^\]]+))?\]/g, (_match, word: string, display?: string) => display ?? word).replace(/[ \t]+/g, " ").trim();
}

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.split(/\r?\n/).map((line) => cleanItemText(line)).filter(Boolean).join("\n");
  return cleaned || null;
}

function richer(current: EconomyItemInfo | undefined, next: EconomyItemInfo): boolean {
  if (!current) return true;
  const weight = (info: EconomyItemInfo) =>
    (info.description ? 4 : 0) + (info.support ? 4 : 0) + info.effects.length * 2
    + info.implicits.length * 2 + (info.directions ? 1 : 0) + (info.flavour ? 1 : 0);
  return weight(next) > weight(current);
}

/** Builds a name lookup from the public item, gem, rune, and flavour exports. */
export function buildEconomyItemInfo(
  baseItems: unknown,
  skillGems: unknown,
  augments: unknown,
  flavourText: unknown = {},
  mods: unknown = {},
): Record<string, EconomyItemInfo> {
  const gems = record(skillGems) ?? {};
  const supportByName = new Map<string, string>();
  for (const value of Object.values(gems)) {
    const gem = record(value);
    const base = record(gem?.base_item);
    const name = typeof base?.display_name === "string" ? base.display_name : null;
    const support = text(gem?.support_text);
    if (name && support) supportByName.set(name, support);
  }
  const augmentById = new Map<string, EconomyItemInfo["effects"]>();
  for (const [id, value] of Object.entries(record(augments) ?? {})) {
    const categories = record(record(value)?.categories) ?? {};
    const effects: EconomyItemInfo["effects"] = [];
    for (const [slot, entry] of Object.entries(categories)) {
      const lines = Array.isArray(record(entry)?.stat_text)
        ? (record(entry)?.stat_text as unknown[]).flatMap((line) => {
            const cleaned = text(line);
            return cleaned ? cleaned.split("\n").map((part) => part.trim()).filter(Boolean) : [];
          })
        : [];
      if (lines.length) effects.push({ slot, lines });
    }
    if (effects.length) augmentById.set(id, effects);
  }
  const flavour = record(flavourText) ?? {};
  const modText = record(mods) ?? {};
  const items: Record<string, EconomyItemInfo> = {};
  for (const [id, value] of Object.entries(record(baseItems) ?? {})) {
    const item = record(value);
    const name = typeof item?.name === "string" ? item.name : "";
    if (!name || item?.release_state === "unreleased") continue;
    const properties = record(item?.properties) ?? {};
    const stack = properties.stack_size;
    const visual = record(item?.visual_identity);
    const visualId = typeof visual?.id === "string" ? visual.id : "";
    const implicits = (Array.isArray(item?.implicits) ? item.implicits : []).flatMap((modId) => {
      const line = text(record(modText[String(modId)])?.text);
      return line ? [line] : [];
    });
    const info: EconomyItemInfo = {
      description: text(properties.description),
      directions: text(properties.directions),
      flavour: text(flavour[visualId]),
      stackSize: typeof stack === "number" && stack > 0 ? stack : null,
      itemClass: typeof item?.item_class === "string" ? item.item_class : "",
      support: supportByName.get(name) ?? null,
      implicits,
      effects: augmentById.get(id) ?? [],
    };
    if (!info.description && !info.directions && !info.flavour && !info.support && !info.implicits.length && !info.effects.length) continue;
    if (richer(items[name], info)) items[name] = info;
  }
  return items;
}
