import assert from "node:assert/strict";
import test from "node:test";
import type { ItemSnapshot, StashTab } from "./types.js";
import { fragmentFolderPages, itemBelongsToFragmentFolder, remapItemsToTabs, unusedTabId } from "./vaultFilter.js";

function tab(partial: Partial<StashTab> & Pick<StashTab, "id" | "name">): StashTab {
  return { path: [], cols: 12, rows: 12, color: "#ffffff", kind: "premium", scanned: true, ...partial };
}

function item(partial: Partial<ItemSnapshot> & Pick<ItemSnapshot, "instanceId" | "tabId" | "tabName" | "name">): ItemSnapshot {
  return {
    priceKey: partial.instanceId,
    tabPath: [],
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    baseType: partial.name,
    rarity: "Normal",
    itemClass: "Misc",
    ilvl: 1,
    stackSize: 1,
    identified: true,
    corrupted: false,
    implicits: [],
    lines: [],
    icon: "gear",
    ...partial,
  };
}

test("Frags/Tablets membership keeps fragments, tablets, and trials and drops other stashes", () => {
  const folder = tab({ id: "tab-5", name: "Frags/Tablets", kind: "special" });
  const pages = [
    tab({ id: "tab-8", name: "Fragments", path: ["Frags/Tablets", "Fragments"], kind: "page" }),
    tab({ id: "tab-9", name: "Irradiated", path: ["Frags/Tablets", "Tablets"], kind: "page" }),
    tab({ id: "tab-10", name: "Sekhemas", path: ["Frags/Tablets", "Trials"], kind: "page" }),
  ];
  const tabs = [
    tab({ id: "tab-3", name: "Uniques" }),
    tab({ id: "tab-4", name: "Gems" }),
    folder,
    tab({ id: "tab-8", name: "Accessories" }),
    ...pages,
  ];
  const items = [
    item({ instanceId: "frag", tabId: "tab-8", tabName: "Fragments", tabPath: ["Frags/Tablets", "Fragments"], name: "Breach Splinter" }),
    item({ instanceId: "tablet", tabId: "tab-9", tabName: "Irradiated", tabPath: ["Frags/Tablets", "Tablets"], name: "Irradiated Tablet", itemClass: "Tablet" }),
    item({ instanceId: "unique-tablet", tabId: "tab-9", tabName: "Irradiated", tabPath: ["Frags/Tablets", "Tablets"], name: "Clear Skies", rarity: "Unique", itemClass: "Tablet" }),
    item({ instanceId: "trial", tabId: "tab-10", tabName: "Sekhemas", tabPath: ["Frags/Tablets", "Trials"], name: "Djinn Barya" }),
    item({ instanceId: "gem", tabId: "tab-8", tabName: "Gems", name: "Spark", itemClass: "Gem", icon: "gem" }),
    item({ instanceId: "unique", tabId: "tab-9", tabName: "Uniques", name: "Headhunter", rarity: "Unique", icon: "unique" }),
    item({ instanceId: "ring", tabId: "tab-8", tabName: "Accessories", name: "Gold Ring" }),
  ];
  const folderPages = fragmentFolderPages(tabs, folder);
  const table = items.filter((entry) => itemBelongsToFragmentFolder(entry, folder, folderPages));
  assert.deepEqual(table.map((entry) => entry.instanceId).sort(), ["frag", "tablet", "trial", "unique-tablet"]);
  assert.equal(table.some((entry) => entry.tabName === "Gems" || entry.tabName === "Uniques" || entry.tabName === "Accessories"), false);
});

test("remapItemsToTabs follows stash path and name after tab ids change", () => {
  const tabs = [
    tab({ id: "tab-4", name: "Gems" }),
    tab({ id: "tab-20", name: "Fragments", path: ["Frags/Tablets", "Fragments"], kind: "page" }),
  ];
  const remapped = remapItemsToTabs([
    item({ instanceId: "gem", tabId: "tab-8", tabName: "Gems", name: "Spark" }),
    item({ instanceId: "frag", tabId: "tab-8", tabName: "Fragments", tabPath: ["Frags/Tablets", "Fragments"], name: "Breach Splinter" }),
  ], tabs);
  assert.equal(remapped.find((entry) => entry.instanceId === "gem")?.tabId, "tab-4");
  assert.equal(remapped.find((entry) => entry.instanceId === "frag")?.tabId, "tab-20");
});

test("unusedTabId skips ids already taken by the stash list", () => {
  const used = new Set(["tab-0", "tab-1", "tab-2"]);
  assert.equal(unusedTabId(used), "tab-3");
  assert.equal(used.has("tab-3"), true);
});
