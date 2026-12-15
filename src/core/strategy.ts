import type { ItemSnapshot, ResolvedStrategy, Strategy } from "./types.js";
import { ninjaCategory } from "../pricing/ninja.js";

export function isTabletItem(item: Pick<ItemSnapshot, "icon" | "itemClass" | "baseType" | "name">): boolean {
  if (item.icon === "tablet") return true;
  const blob = `${item.itemClass} ${item.baseType} ${item.name}`.toLowerCase();
  return blob.includes("tablet") || blob.includes("augment");
}

export function resolveStrategy(item: ItemSnapshot, requested: Strategy): ResolvedStrategy {
  if (item.rarity.toLowerCase() === "unique") return "trade_simple";
  if (requested !== "auto") return requested;
  if (isTabletItem(item)) return "trade_full";
  if (ninjaCategory(item)) return "ninja";
  if (item.lines.length > 0 || item.implicits.length > 0 || item.rarity.toLowerCase() === "rare" || item.rarity.toLowerCase() === "magic") {
    return "trade_full";
  }
  return "trade_simple";
}
