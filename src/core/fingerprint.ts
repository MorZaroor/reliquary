import { withTrialFields } from "./trials.js";
import type { ItemLine, ItemSnapshot } from "./types.js";

export type ItemDraft = Omit<ItemSnapshot, "priceKey">;

function lineKey(line: ItemLine): string {
  return `${line.text}|${line.values.join(",")}`;
}

export function priceIdentity(item: ItemDraft): string {
  return JSON.stringify({
    name: item.name,
    baseType: item.baseType,
    rarity: item.rarity,
    itemClass: item.itemClass,
    ilvl: item.ilvl,
    areaLevel: item.areaLevel ?? null,
    trials: item.trials ?? null,
    ultimatumHint: item.ultimatumHint ?? null,
    corrupted: item.corrupted,
    identified: item.identified,
    implicits: item.implicits.map(lineKey).sort(),
    lines: item.lines.map(lineKey).sort(),
  });
}

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function priceKeyFor(item: ItemDraft): string {
  const identity = priceIdentity(item);
  return `${fnv1a(identity)}${fnv1a(identity.split("").reverse().join(""))}`;
}

export function withPriceKey(item: ItemDraft): ItemSnapshot {
  const filled = withTrialFields(item);
  return { ...filled, priceKey: priceKeyFor(filled) };
}
