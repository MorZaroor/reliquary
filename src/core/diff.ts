import type { ItemSnapshot, StashDiff, StashSnapshot } from "./types.js";

function moved(prev: ItemSnapshot, next: ItemSnapshot): boolean {
  return (
    prev.priceKey !== next.priceKey ||
    prev.stackSize !== next.stackSize ||
    prev.tabId !== next.tabId ||
    prev.x !== next.x ||
    prev.y !== next.y
  );
}

export function diffSnapshots(prev: StashSnapshot | null, next: StashSnapshot): StashDiff {
  if (!prev) {
    return { added: next.items, removed: [], changed: [], dirty: next.items.length > 0 };
  }
  const previous = new Map(prev.items.map((item) => [item.instanceId, item]));
  const current = new Map(next.items.map((item) => [item.instanceId, item]));
  const added: ItemSnapshot[] = [];
  const changed: ItemSnapshot[] = [];
  const removed: ItemSnapshot[] = [];
  for (const item of next.items) {
    const old = previous.get(item.instanceId);
    if (!old) added.push(item);
    else if (moved(old, item)) changed.push(item);
  }
  for (const item of prev.items) {
    if (!current.has(item.instanceId)) removed.push(item);
  }
  return {
    added,
    removed,
    changed,
    dirty: added.length + removed.length + changed.length > 0,
  };
}
