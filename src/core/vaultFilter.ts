import type { ItemSnapshot, StashTab } from "./types.js";

export function isFragmentFolderName(name: string | undefined): boolean {
  return name === "Frags/Tablets" || name === "Boss/Tablets";
}

export function fragmentFolderPages(tabs: StashTab[], folder: StashTab | null): StashTab[] {
  if (!folder || !isFragmentFolderName(folder.name)) return [];
  return tabs.filter((tab) => tab.kind === "page" && tab.path[0] === folder.name);
}

function samePath(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((part, index) => part === right[index]);
}

/** True when the item was stored on the Frags/Tablets stash or one of its pages. */
export function itemBelongsToFragmentFolder(item: ItemSnapshot, folder: StashTab, pages: StashTab[]): boolean {
  if (item.tabPath[0] === folder.name) return true;
  if (item.tabName === folder.name && item.tabPath.length === 0) return true;
  return pages.some((page) => item.tabName === page.name && samePath(item.tabPath, page.path));
}

export function tabKey(path: string[], name: string): string {
  return [...path, name].join("\0");
}

export function remapItemsToTabs(items: ItemSnapshot[], tabs: StashTab[]): ItemSnapshot[] {
  const idByKey = new Map(tabs.map((tab) => [tabKey(tab.path, tab.name), tab.id]));
  return items.map((item) => {
    const tabId = idByKey.get(tabKey(item.tabPath, item.tabName));
    if (!tabId || tabId === item.tabId) return item;
    return { ...item, tabId };
  });
}

export function unusedTabId(used: Set<string>): string {
  let index = 0;
  while (used.has(`tab-${index}`)) index += 1;
  const id = `tab-${index}`;
  used.add(id);
  return id;
}
