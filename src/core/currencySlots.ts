import type { ItemSnapshot } from "./types.js";

export interface SpecialSlot {
  x: number;
  y: number;
  name: string;
}

/** Currency spare slots sit in the bottom 2x7 and accept any stack that has no named slot. */
export const CURRENCY_SPARE_FIRST = 27;

function slotName(slot: SpecialSlot): string {
  return slot.name.trim().toLowerCase();
}

function slotKey(slot: SpecialSlot): string {
  return `${slot.x},${slot.y}`;
}

function itemNames(item: ItemSnapshot): string[] {
  return [item.baseType, item.name].map((name) => name.trim().toLowerCase()).filter(Boolean);
}

/** Places named currency and rune slots, then the currency tab's spare 2x7 by scan index. */
export function placeSpecialItems(
  layout: "currency" | "runes",
  slots: SpecialSlot[],
  items: ItemSnapshot[],
): { bySlot: Map<string, ItemSnapshot>; unplaced: ItemSnapshot[] } {
  const bySlot = new Map<string, ItemSnapshot>();
  const spare = layout === "currency" ? slots.filter((slot) => slot.y >= 630) : [];
  const unplaced: ItemSnapshot[] = [];
  for (const item of items) {
    if (layout === "currency" && item.x >= CURRENCY_SPARE_FIRST && item.x < CURRENCY_SPARE_FIRST + spare.length) {
      const slot = spare[item.x - CURRENCY_SPARE_FIRST];
      if (slot && !bySlot.has(slotKey(slot))) {
        bySlot.set(slotKey(slot), item);
        continue;
      }
    }
    const names = itemNames(item);
    const slot = slots.find((entry) => entry.name && names.includes(slotName(entry)) && !bySlot.has(slotKey(entry)));
    if (!slot) {
      unplaced.push(item);
      continue;
    }
    bySlot.set(slotKey(slot), item);
  }
  return { bySlot, unplaced };
}

export function specialSlotKey(slot: SpecialSlot): string {
  return slotKey(slot);
}
