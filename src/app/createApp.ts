import { diffSnapshots } from "../core/diff.js";
import { exportCsv, exportJson } from "../core/export.js";
import { tabLabel } from "../core/format.js";
import { RateLimiter } from "../core/rateLimit.js";
import { resolveStrategy } from "../core/strategy.js";
import type {
  AppState,
  ItemSnapshot,
  PriceQuote,
  QueueJob,
  Settings,
  StashSnapshot,
  Strategy,
  Toast,
} from "../core/types.js";
import { capHistory, diffInventory, isInventoryCurrency, quoteForItem, shouldAutoPriceInventoryItem } from "../core/inventory.js";
import { buildMarketBook, cachedUniqueQuote, isUniqueItem, itemOnCurrencyTab, marketQuoteFor, uniqueCacheKey, uniqueCacheStale } from "../core/market.js";
import { cachedTrialQuote, isSharedTrialItem, trialCacheKey } from "../core/trials.js";
import { leagueCurrencyRates, withSavedCurrencyRates, type EconomySnapshot } from "../core/economy.js";
import { withPriceKey } from "../core/fingerprint.js";
import { DEFAULT_INVENTORY_STATE, DEFAULT_SETTINGS } from "../core/types.js";
import { remapItemsToTabs, tabKey, unusedTabId } from "../core/vaultFilter.js";
import type { Pricer } from "../pricing/pricer.js";
import { FixtureSource } from "../reader/fixtureSource.js";
import type { StashSource } from "../reader/source.js";

export interface LeagueVault {
  snapshot: StashSnapshot | null;
  prices: Record<string, PriceQuote>;
  uniquePrices?: Record<string, PriceQuote>;
  trialPrices?: Record<string, PriceQuote>;
}

export interface Persist {
  load(league: string): Promise<LeagueVault>;
  save(league: string, vault: LeagueVault): Promise<void>;
}

export interface ReliquaryApp {
  start(): void;
  stop(): void;
  getState(): AppState;
  subscribe(listener: (state: AppState) => void): () => void;
  updateSettings(patch: Partial<Settings>): Promise<void>;
  scanNow(): Promise<void>;
  forceInventoryCheck(): Promise<void>;
  priceInventory(mode: "all" | "unpriced"): Promise<void>;
  priceInventoryItem(instanceId: string): Promise<void>;
  applyMarketPrices(): Promise<void>;
  refreshKnownUniques(): Promise<void>;
  select(ids: string[], mode?: "replace" | "toggle"): void;
  enqueueSelected(strategy?: Strategy): Promise<void>;
  enqueueItems(ids: string[], strategy?: Strategy): Promise<void>;
  cancelQueue(): void;
  dismissToast(id: string): void;
  setAuthed(authed: boolean): void;
  setKeyringAvailable(available: boolean): void;
  setSample(on: boolean): Promise<void>;
  fixtureSetOpen(open: boolean): Promise<void>;
  fixtureAlter(): Promise<void>;
  exportVault(format: "json" | "csv"): string;
}

export interface CreateAppOptions {
  reader: StashSource;
  pricer: Pricer;
  persist: Persist;
  settings?: Settings;
  saveSettings?: (settings: Settings) => Promise<void>;
  now?: () => number;
  authed?: boolean;
  tradeLinks?: (items: ItemSnapshot[], league: string) => Promise<ItemSnapshot[]>;
  /** Opens sign-in when a trade price needs a session. True means the session is ready. */
  ensureTradeLogin?: () => Promise<boolean>;
  /** Waits while trade verification (e.g. Cloudflare) is in progress. */
  waitForTrade?: () => Promise<void>;
  /** Saved poe.ninja snapshots for the current league, used to price exchange items and uniques. */
  marketSnapshots?: (league: string) => Promise<import("../core/economy.js").EconomySnapshot[]>;
}

function isLiveIndex(snapshot: StashSnapshot | null): boolean {
  return !!snapshot && snapshot.tabs.length >= 8 && snapshot.tabs.some((tab) => !!tab.color);
}

export function mergeSnapshots(previous: StashSnapshot | null, incoming: StashSnapshot): StashSnapshot {
  if (!previous || !isLiveIndex(previous) || !isLiveIndex(incoming)) {
    if (previous && isLiveIndex(previous) && !isLiveIndex(incoming)) return previous;
    return incoming;
  }
  const prevByKey = new Map(previous.tabs.map((tab) => [tabKey(tab.path, tab.name), tab]));
  const incomingTabs = incoming.tabs.map((tab) => {
    const old = prevByKey.get(tabKey(tab.path, tab.name));
    if (tab.kind === "folder" || tab.scanned || !old?.scanned) return tab;
    return { ...tab, scanned: true, cols: old.cols || tab.cols, rows: old.rows || tab.rows };
  });
  const incomingKeys = new Set(incomingTabs.map((tab) => tabKey(tab.path, tab.name)));
  // The live stash list does not include fragment pages. Keep pages already read this session.
  // Scanner tab ids are the current list index, so a retained page must not keep an id that
  // now belongs to another stash after the list grows or reorders.
  const usedIds = new Set(incomingTabs.map((tab) => tab.id));
  const retainedPages = previous.tabs
    .filter((tab) => tab.kind === "page" && !incomingKeys.has(tabKey(tab.path, tab.name)))
    .map((tab) => {
      if (!usedIds.has(tab.id)) {
        usedIds.add(tab.id);
        return tab;
      }
      return { ...tab, id: unusedTabId(usedIds) };
    });
  const tabs = [...incomingTabs, ...retainedPages];
  const scannedNow = new Set(
    incoming.tabs.filter((tab) => tab.scanned).map((tab) => tabKey(tab.path, tab.name)),
  );
  const idByKey = new Map(tabs.map((tab) => [tabKey(tab.path, tab.name), tab.id]));
  const folderKeys = new Set(
    tabs.filter((tab) => tab.kind === "folder").map((tab) => tabKey(tab.path, tab.name)),
  );
  const kept = previous.items.flatMap((item) => {
    const key = tabKey(item.tabPath, item.tabName);
    if (folderKeys.has(key) || scannedNow.has(key) || !idByKey.has(key)) return [];
    const tabId = idByKey.get(key);
    if (!tabId) return [];
    return tabId === item.tabId ? [item] : [{ ...item, tabId }];
  });
  const freshCells = new Set(
    incoming.items.filter((item) => scannedNow.has(tabKey(item.tabPath, item.tabName))).map(itemCellKey),
  );
  const keptUnique = kept.filter((item) => !freshCells.has(itemCellKey(item)));
  return { ...incoming, tabs, items: [...keptUnique, ...incoming.items] };
}

function itemCellKey(item: ItemSnapshot): string {
  const mods = [...item.implicits, ...item.lines].map((line) => `${line.text}:${line.values.join(",")}`).join("\n");
  return [item.baseType, item.name, item.rarity, item.ilvl, item.x, item.y, mods].join("\0");
}

function cloneState(state: AppState): AppState {
  return {
    ...state,
    settings: { ...state.settings, hotkeys: { ...state.settings.hotkeys } },
    snapshot: state.snapshot,
    prices: state.prices,
    queue: state.queue.map((job) => ({ ...job })),
    selectedIds: [...state.selectedIds],
    removed: state.removed,
    toasts: state.toasts.map((toast) => ({ ...toast })),
    leagues: [...state.leagues],
    inventory: {
      ...state.inventory,
      snapshot: state.inventory.snapshot,
      removedHistory: state.inventory.removedHistory.map((item) => ({ ...item })),
    },
  };
}

export function createReliquaryApp(options: CreateAppOptions): ReliquaryApp {
  const now = options.now ?? (() => Date.now());
  const limiter = new RateLimiter(options.settings?.rateMode ?? DEFAULT_SETTINGS.rateMode, options.settings?.customDelayMs ?? DEFAULT_SETTINGS.customDelayMs);
  let timer: ReturnType<typeof setInterval> | undefined;
  let ticking = false;
  let pumping = false;
  let cancel = false;
  let activeAbort: AbortController | null = null;
  let seen: StashSnapshot | null = null;
  let uniquePrices: Record<string, PriceQuote> = {};
  let trialPrices: Record<string, PriceQuote> = {};
  let marketBook = buildMarketBook([]);
  const listeners = new Set<(state: AppState) => void>();
  const sampleReader = new FixtureSource(() => state.settings.league);
  const activeReader = () => (state.sample ? sampleReader : options.reader);

  const state: AppState = {
    settings: {
      ...structuredClone(DEFAULT_SETTINGS),
      ...structuredClone(options.settings ?? DEFAULT_SETTINGS),
      hotkeys: { ...DEFAULT_SETTINGS.hotkeys, ...(options.settings?.hotkeys ?? {}) },
      priceCurrency: options.settings?.priceCurrency === "exalted" || options.settings?.priceCurrency === "chaos" ? options.settings.priceCurrency : "divine",
    },
    mode: options.reader.mode,
    sample: false,
    stashOpen: false,
    readerMessage: null,
    scanning: false,
    dirty: false,
    lastScanAt: null,
    snapshot: null,
    removed: [],
    prices: {},
    queue: [],
    selectedIds: [],
    authed: options.authed ?? false,
    keyringAvailable: null,
    toasts: [],
    leagues: [options.settings?.league ?? DEFAULT_SETTINGS.league],
    inventory: structuredClone(DEFAULT_INVENTORY_STATE),
    currencyRates: { exaltedPerDivine: null, chaosPerDivine: null },
  };

  function emit(): void {
    const snapshot = cloneState(state);
    for (const listener of listeners) listener(snapshot);
  }

  limiter.onWait = (ms) => {
    const job = state.queue.find((entry) => entry.status === "running");
    if (!job || ms < 1000) return;
    job.error = `Waiting ${Math.ceil(ms / 1000)}s so the trade site does not lock us out`;
    emit();
  };

  function notify(text: string): void {
    const toast: Toast = { id: `t-${now()}-${state.toasts.length}`, text, at: new Date(now()).toISOString() };
    state.toasts = [...state.toasts.slice(-4), toast];
  }

  async function stampTradeLinks(snapshot: StashSnapshot | null): Promise<StashSnapshot | null> {
    if (!snapshot || !options.tradeLinks) return snapshot;
    try {
      const items = await options.tradeLinks(snapshot.items, snapshot.league);
      return { ...snapshot, items };
    } catch {
      return snapshot;
    }
  }

  async function hydrate(league: string): Promise<void> {
    const vault = await options.persist.load(league);
    state.snapshot = await stampTradeLinks(vault.snapshot);
    state.prices = vault.prices;
    uniquePrices = vault.uniquePrices ?? {};
    trialPrices = vault.trialPrices ?? {};
    await applyMarketPrices();
    state.dirty = false;
    state.removed = [];
    state.lastScanAt = vault.snapshot?.capturedAt ?? null;
    if (state.snapshot && vault.snapshot && state.snapshot.items.some((item, index) => item.tradeUrl !== vault.snapshot?.items[index]?.tradeUrl)) {
      await persistCurrent();
    }
  }

  async function persistCurrent(): Promise<void> {
    await options.persist.save(state.settings.league, {
      snapshot: state.snapshot,
      prices: state.prices,
      uniquePrices,
      trialPrices,
    });
  }

  async function loadMarket(): Promise<void> {
    if (!options.marketSnapshots) {
      marketBook = buildMarketBook([]);
      state.currencyRates = { exaltedPerDivine: null, chaosPerDivine: null };
      return;
    }
    try {
      const snapshots = (await options.marketSnapshots(state.settings.league)).map(withSavedCurrencyRates);
      marketBook = buildMarketBook(snapshots);
      state.currencyRates = leagueCurrencyRates(snapshots);
    } catch {
      marketBook = buildMarketBook([]);
      state.currencyRates = { exaltedPerDivine: null, chaosPerDivine: null };
    }
  }

  function quoteFromMarket(item: ItemSnapshot): PriceQuote | null {
    const live = marketQuoteFor(item, marketBook);
    if (live) return live;
    if (isUniqueItem(item)) return cachedUniqueQuote(item, uniquePrices, now());
    if (isSharedTrialItem(item)) return cachedTrialQuote(item, trialPrices, now());
    return null;
  }

  function applyQuotes(items: ItemSnapshot[]): boolean {
    let changed = false;
    const next = { ...state.prices };
    for (const item of items) {
      const quote = quoteFromMarket(item);
      if (!quote) continue;
      const current = next[item.priceKey];
      if (current && current.amount === quote.amount && current.pricedAt === quote.pricedAt && current.note === quote.note) continue;
      next[item.priceKey] = quote;
      changed = true;
    }
    if (changed) state.prices = next;
    return changed;
  }

  async function applyMarketPrices(): Promise<void> {
    await loadMarket();
    const items = [...(state.snapshot?.items ?? []), ...(state.inventory.snapshot?.items ?? [])];
    const changed = applyQuotes(items);
    const staleUniques = (state.snapshot?.items ?? []).filter((item) => isUniqueItem(item) && !marketQuoteFor(item, marketBook) && uniqueCacheStale(item, uniquePrices, now()));
    if (changed) await persistCurrent();
    if (state.mode !== "fixture" && !state.sample && staleUniques.length) await enqueueMarketUniques(staleUniques);
  }

  async function enqueueMarketUniques(items: ItemSnapshot[]): Promise<void> {
    const pending = new Set(state.queue.filter((job) => job.status === "waiting" || job.status === "running").map((job) => job.instanceId));
    const fresh = items.filter((item) => !pending.has(item.instanceId));
    if (!fresh.length) return;
    if (options.ensureTradeLogin) {
      const signedIn = await options.ensureTradeLogin();
      if (!signedIn) return;
      state.authed = true;
    }
    const jobs: QueueJob[] = fresh.map((item) => ({
      id: `q-unique-${item.instanceId}-${now()}`,
      instanceId: item.instanceId,
      name: item.name,
      strategy: "trade_simple",
      status: "waiting",
    }));
    state.queue = [...state.queue.filter((job) => job.status !== "done" && job.status !== "stopped"), ...jobs];
    emit();
    await pump();
  }

  async function apply(snapshot: StashSnapshot, message: string): Promise<void> {
    const readNow = snapshot.tabs.filter((tab) => tab.scanned).map((tab) => tabLabel(tab.path, tab.name));
    const merged = mergeSnapshots(state.snapshot, snapshot);
    const stamped = (await stampTradeLinks({
      ...merged,
      league: state.settings.league,
      capturedAt: new Date(now()).toISOString(),
      id: `scan-${now()}`,
    })) as StashSnapshot;
    const diff = diffSnapshots(state.snapshot, stamped);
    state.snapshot = stamped;
    state.removed = diff.removed;
    state.dirty = false;
    state.lastScanAt = stamped.capturedAt;
    state.selectedIds = state.selectedIds.filter((id) => stamped.items.some((item) => item.instanceId === id));
    await persistCurrent();
    await applyMarketPrices();
    if (message === "Scan finished" && isLiveIndex(snapshot) && readNow.length === 0) {
      notify("The page open in game is not read yet. Open that stash page, then scan. Nothing was switched.");
      return;
    }
    const where = readNow.length > 3 ? ` Read ${readNow.length} stashes.` : readNow.length ? ` Read ${readNow.join(", ")}.` : "";
    notify(`${message}.${where} ${stamped.items.length} items.`);
  }

  async function scanNow(): Promise<void> {
    state.scanning = true;
    emit();
    try {
      const poll = await activeReader().poll();
      if (poll.state !== "open") {
        seen = null;
        state.stashOpen = false;
        state.readerMessage = poll.state === "closed" ? null : poll.message;
        notify(poll.state === "closed" ? "Open your stash in game, then scan." : (poll.message ?? "Open your stash in game, then scan."));
        return;
      }
      state.stashOpen = true;
      state.readerMessage = null;
      seen = { ...poll.snapshot, league: state.settings.league };
      await apply(seen, "Scan finished");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Scan failed.");
    } finally {
      state.scanning = false;
      emit();
    }
  }

  async function tick(): Promise<void> {
    if (ticking) return;
    ticking = true;
    try {
    const poll = await activeReader().poll();
    if (poll.state === "closed") {
      state.stashOpen = false;
      state.readerMessage = null;
      seen = null;
      emit();
      return;
    }
    if (poll.state === "probe" || poll.state === "error") {
      state.stashOpen = false;
      seen = null;
      state.readerMessage = poll.message;
      emit();
      return;
    }
    const opened = !state.stashOpen;
    state.stashOpen = true;
    state.readerMessage = null;
    seen = { ...poll.snapshot, league: state.settings.league };
    const mode = state.settings.scanMode;
    if (isLiveIndex(seen) && !state.sample) {
      const current = state.snapshot;
      if (!current || !isLiveIndex(current)) {
        await apply(seen, "Stash list read");
        emit();
        return;
      }
      const quiet = mergeSnapshots(current, {
        ...seen,
        items: [],
        tabs: seen.tabs.map((tab) => ({ ...tab, scanned: false })),
      });
      const tabsChanged = JSON.stringify(quiet.tabs) !== JSON.stringify(current.tabs);
      if (tabsChanged) {
        state.snapshot = { ...current, tabs: quiet.tabs, items: remapItemsToTabs(current.items, quiet.tabs) };
        await persistCurrent();
      }
      const base = state.snapshot ?? current;
      const next = mergeSnapshots(base, seen);
      const diff = diffSnapshots(base, next);
      const becameDirty = diff.dirty && !state.dirty;
      state.dirty = diff.dirty;
      if (!diff.dirty) {
        emit();
        return;
      }
      if (mode === "on_open_and_dirty") await apply(seen, "Stash change scanned");
      else if (becameDirty) notify("Stash changed since the last scan.");
      emit();
      return;
    }
    if (!state.snapshot) {
      state.dirty = false;
      if (opened && mode !== "manual") await apply(seen, "Opened stash scanned");
      else if (opened) notify("Stash is open. Scan when you are ready.");
      emit();
      return;
    }
    const diff = diffSnapshots(state.snapshot, seen);
    const becameDirty = diff.dirty && !state.dirty;
    state.dirty = diff.dirty;
    if (!diff.dirty) {
      emit();
      return;
    }
    if (mode === "on_open_and_dirty") {
      await apply(seen, "Stash change scanned");
    } else if (becameDirty) {
      notify("Stash changed since the last scan.");
    }
    emit();
    } finally {
      await inventoryTick(false);
      ticking = false;
    }
  }

  function inventoryPriceIsUsable(item: ItemSnapshot): boolean {
    const quote = quoteForItem(item, state.prices);
    if (!quote || quote.linesSkipped.length > 0) return false;
    if (item.rarity.toLowerCase() === "unique") return quote.strategy === "trade_simple" || quote.strategy === "ninja";
    return true;
  }

  async function enqueueInventoryItems(items: ItemSnapshot[], force = false) {
    if (!items.length) return;
    const pending = new Set(
      state.queue.filter((job) => job.status === "waiting" || job.status === "running").map((job) => job.instanceId),
    );
    const chosen = state.settings.defaultStrategy;
    const ignored = state.settings.inventoryIgnoredCells ?? [];
    const fresh = items.filter((item) => {
      if (!shouldAutoPriceInventoryItem(item, ignored) || pending.has(item.instanceId)) return false;
      const cached = quoteFromMarket(item);
      if (cached) {
        state.prices = { ...state.prices, [item.priceKey]: cached };
        return false;
      }
      return force || !inventoryPriceIsUsable(item);
    });
    if (!fresh.length) return;
    const needsTrade = fresh.some((item) => resolveStrategy(item, chosen) !== "ninja");
    if (needsTrade && options.ensureTradeLogin) {
      const signedIn = await options.ensureTradeLogin();
      if (!signedIn) return;
      state.authed = true;
    }
    const jobs: QueueJob[] = fresh.map((item) => ({
      id: `q-inv-${item.instanceId}-${now()}`,
      instanceId: item.instanceId,
      name: item.name,
      strategy: resolveStrategy(item, chosen),
      status: "waiting",
      lane: "inventory",
    }));
    const rest = state.queue.filter((job) => job.status !== "done" && job.status !== "stopped");
    state.queue = [...jobs, ...rest];
    emit();
    await pump();
  }

  async function inventoryTick(force: boolean) {
    const reader = activeReader();
    if (!reader.pollInventory || state.sample) return;
    const forceRun = force || state.inventory.forcePending;
    if (!forceRun && state.settings.inventoryWatch === "off") {
      state.inventory.watching = false;
      return;
    }
    let poll;
    try {
      poll = await reader.pollInventory();
    } catch (error) {
      state.inventory.forcePending = false;
      state.inventory.watching = false;
      state.inventory.message = error instanceof Error ? error.message : "Inventory scan failed.";
      emit();
      return;
    }
    state.inventory.forcePending = false;
    if (poll.state === "closed") {
      state.inventory.message = null;
      state.inventory.watching = false;
      return;
    }
    if (poll.state === "probe" || poll.state === "error") {
      state.inventory.message = poll.message;
      state.inventory.watching = false;
      return;
    }
    state.inventory.message = null;
    state.inventory.stashUiOpen = poll.stashUiOpen;
    state.inventory.inMap = poll.inMap;
    state.inventory.watching = true;
    if (!poll.snapshot) return;
    const stamped: StashSnapshot = {
      ...poll.snapshot,
      league: state.settings.league,
      items: poll.snapshot.items.map((item) => withPriceKey(item)),
    };
    const previous = state.inventory.snapshot;
    const { added, removed } = diffInventory(previous, stamped);
    state.inventory.snapshot = stamped;
    if (removed.length) {
      state.inventory.removedHistory = capHistory(
        [...removed.map((item) => withPriceKey(item)), ...state.inventory.removedHistory],
        100,
      );
    }
    const becameIdentified = stamped.items.filter((item) => {
      const prior = previous?.items.find((row) => row.instanceId === item.instanceId);
      return item.identified && prior && !prior.identified;
    });
    const linesChanged = stamped.items.filter((item) => {
      const prior = previous?.items.find((row) => row.instanceId === item.instanceId);
      return prior != null && prior.priceKey !== item.priceKey;
    });
    const seen = new Set<string>();
    const newItems = [...added, ...becameIdentified, ...linesChanged].filter((item) => {
      if (seen.has(item.instanceId)) return false;
      seen.add(item.instanceId);
      return true;
    });
    emit();
    await applyMarketPrices();
    if (!forceRun && newItems.length) await enqueueInventoryItems(newItems);
  }

  async function priceInventory(mode: "all" | "unpriced") {
    const ignored = state.settings.inventoryIgnoredCells ?? [];
    const items = (state.inventory.snapshot?.items ?? []).filter((item) => {
      if (!shouldAutoPriceInventoryItem(item, ignored)) return false;
      if (mode === "unpriced") return !inventoryPriceIsUsable(item);
      return true;
    });
    await enqueueInventoryItems(items, mode === "all");
  }

  async function priceInventoryItem(instanceId: string) {
    const item = state.inventory.snapshot?.items.find((entry) => entry.instanceId === instanceId)
      ?? state.inventory.removedHistory.find((entry) => entry.instanceId === instanceId);
    if (!item || !item.identified || (isInventoryCurrency(item) && !isSharedTrialItem(item))) return;
    const pending = new Set(
      state.queue.filter((job) => job.status === "waiting" || job.status === "running").map((job) => job.instanceId),
    );
    if (pending.has(item.instanceId)) return;
    const chosen = state.settings.defaultStrategy;
    if (resolveStrategy(item, chosen) !== "ninja" && options.ensureTradeLogin) {
      const signedIn = await options.ensureTradeLogin();
      if (!signedIn) return;
      state.authed = true;
    }
    state.queue = [
      {
        id: `q-inv-${item.instanceId}-${now()}`,
        instanceId: item.instanceId,
        name: item.name,
        strategy: resolveStrategy(item, chosen),
        status: "waiting",
        lane: "inventory",
      },
      ...state.queue.filter((job) => job.status !== "done" && job.status !== "stopped"),
    ];
    emit();
    await pump();
  }

  async function pump(): Promise<void> {
    if (pumping) return;
    pumping = true;
    cancel = false;
    try {
      while (!cancel) {
        const job =
          state.queue.find((entry) => entry.status === "waiting" && entry.lane === "inventory")
          ?? state.queue.find((entry) => entry.status === "waiting");
        if (!job) break;
        job.status = "running";
        emit();
        const item =
          state.inventory.snapshot?.items.find((entry) => entry.instanceId === job.instanceId)
          ?? state.snapshot?.items.find((entry) => entry.instanceId === job.instanceId);
        if (!item) {
          job.status = "error";
          job.error = job.lane === "inventory" ? "That item is no longer in your inventory." : "That item is no longer in the scanned stash.";
          emit();
          continue;
        }
        try {
          if (cancel) break;
          const reused = isSharedTrialItem(item) ? cachedTrialQuote(item, trialPrices, now()) : null;
          if (reused) {
            state.prices = { ...state.prices, [item.priceKey]: reused };
            job.status = "done";
            job.error = undefined;
            await persistCurrent();
            emit();
            continue;
          }
          activeAbort = new AbortController();
          const quote = await options.pricer.price(item, {
            league: state.settings.league,
            strategy: job.strategy,
            authed: state.authed,
            signal: activeAbort.signal,
            beforeRequest: async () => {
              if (cancel || activeAbort?.signal.aborted) throw new DOMException("The price check was stopped.", "AbortError");
              await options.waitForTrade?.();
              if (cancel || activeAbort?.signal.aborted) throw new DOMException("The price check was stopped.", "AbortError");
              const ready = await limiter.waitTurn();
              if (!ready || cancel || activeAbort?.signal.aborted) throw new DOMException("The price check was stopped.", "AbortError");
              if (job.error?.startsWith("Waiting ")) job.error = undefined;
            },
            noteResponse: (headers) => limiter.noteHeaders(headers),
          });
          if (cancel) break;
          state.prices = { ...state.prices, [item.priceKey]: quote };
          if (isUniqueItem(item)) {
            uniquePrices = { ...uniquePrices, [uniqueCacheKey(item)]: quote };
            applyQuotes([...(state.snapshot?.items ?? []), ...(state.inventory.snapshot?.items ?? [])]);
          }
          const trialKey = trialCacheKey(item);
          if (trialKey) {
            trialPrices = { ...trialPrices, [trialKey]: quote };
            applyQuotes([...(state.snapshot?.items ?? []), ...(state.inventory.snapshot?.items ?? [])]);
          }
          job.status = "done";
          job.error = undefined;
          await persistCurrent();
        } catch (error) {
          if (cancel || (error instanceof Error && error.name === "AbortError")) {
            job.status = "stopped";
            job.error = undefined;
            break;
          }
          job.status = "error";
          job.error = error instanceof Error ? error.message : "Price check failed";
          const wait = /wait (\d+)s/.exec(job.error);
          if (wait) limiter.penalize(Number(wait[1]) * 1000);
          if (job.lane === "inventory" && wait) {
            job.status = "waiting";
            job.error = `Retrying after the trade site wait (${wait[1]}s)`;
          }
        } finally {
          activeAbort = null;
        }
        emit();
      }
    } finally {
      if (cancel) {
        for (const job of state.queue) {
          if (job.status === "waiting" || job.status === "running") {
            job.status = "stopped";
            job.error = undefined;
          }
        }
      } else if (state.queue.some((job) => job.status === "done")) {
        notify("Price queue finished.");
      }
      pumping = false;
      cancel = false;
      emit();
    }
  }

  return {
    start() {
      if (timer) return;
      void hydrate(state.settings.league).then(() => {
        emit();
        void tick();
        timer = setInterval(() => void tick(), state.settings.pollIntervalMs);
      });
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
      cancel = true;
    },
    getState: () => cloneState(state),
    subscribe(listener) {
      listeners.add(listener);
      listener(cloneState(state));
      return () => listeners.delete(listener);
    },
    async updateSettings(patch) {
      const previousLeague = state.settings.league;
      state.settings = {
        ...state.settings,
        ...patch,
        hotkeys: { ...state.settings.hotkeys, ...patch.hotkeys },
        priceCurrency: patch.priceCurrency === "exalted" || patch.priceCurrency === "chaos" || patch.priceCurrency === "divine"
          ? patch.priceCurrency
          : (state.settings.priceCurrency ?? "divine"),
      };
      limiter.configure(state.settings.rateMode, state.settings.customDelayMs);
      if (!state.leagues.includes(state.settings.league)) {
        state.leagues = [...state.leagues, state.settings.league];
      }
      await options.saveSettings?.(state.settings);
      if (patch.inventoryWatch === "off") {
        state.inventory.watching = false;
        if (state.inventory.message?.startsWith("Auto watch is idle")) state.inventory.message = null;
      }
      if (state.settings.league !== previousLeague) await hydrate(state.settings.league);
      else if (patch.inventoryIgnoredCells) emit();
      if (timer) {
        clearInterval(timer);
        timer = setInterval(() => void tick(), state.settings.pollIntervalMs);
      }
      emit();
    },
    scanNow,
    forceInventoryCheck: () => inventoryTick(true),
    priceInventory,
    priceInventoryItem,
    applyMarketPrices,
    async refreshKnownUniques() {
      await applyMarketPrices();
      const seen = new Set<string>();
      const items = (state.snapshot?.items ?? []).filter((item) => {
        if (!isUniqueItem(item)) return false;
        const key = uniqueCacheKey(item);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      await enqueueMarketUniques(items);
      await applyMarketPrices();
    },
    select(ids, mode = "replace") {
      if (mode === "toggle") {
        const next = new Set(state.selectedIds);
        for (const id of ids) {
          if (next.has(id)) next.delete(id);
          else next.add(id);
        }
        state.selectedIds = [...next];
      } else {
        state.selectedIds = [...ids];
      }
      emit();
    },
    enqueueSelected(strategy) {
      return this.enqueueItems(state.selectedIds, strategy);
    },
    async enqueueItems(ids, strategy) {
      const chosen = strategy ?? state.settings.defaultStrategy;
      const wanted = new Set(ids);
      const pending = new Set(
        state.queue.filter((job) => job.status === "waiting" || job.status === "running").map((job) => job.instanceId),
      );
      const tabs = state.snapshot?.tabs ?? [];
      const items = (state.snapshot?.items ?? []).filter((item) => {
        if (!wanted.has(item.instanceId) || pending.has(item.instanceId)) return false;
        if (itemOnCurrencyTab(item, tabs)) return false;
        const market = quoteFromMarket(item);
        if (market) {
          state.prices = { ...state.prices, [item.priceKey]: market };
          return false;
        }
        return true;
      });
      if (!items.length) {
        await persistCurrent();
        notify(ids.length ? "Those items are already priced from economy data, on the currency tab, or waiting in the queue." : "Select at least one item in the vault.");
        emit();
        return;
      }
      const needsTrade = items.some((item) => resolveStrategy(item, chosen) !== "ninja");
      if (needsTrade && options.ensureTradeLogin) {
        const signedIn = await options.ensureTradeLogin();
        if (!signedIn) return;
        state.authed = true;
      }
      const jobs: QueueJob[] = items.map((item) => ({
        id: `q-${item.instanceId}-${now()}`,
        instanceId: item.instanceId,
        name: item.name,
        strategy: resolveStrategy(item, chosen),
        status: "waiting",
      }));
      state.queue = [...state.queue.filter((job) => job.status !== "done" && job.status !== "stopped"), ...jobs];
      emit();
      await pump();
    },
    cancelQueue() {
      cancel = true;
      activeAbort?.abort();
      limiter.wake();
      let stopped = false;
      for (const job of state.queue) {
        if (job.status === "waiting" || job.status === "running") {
          job.status = "stopped";
          job.error = undefined;
          stopped = true;
        }
      }
      if (stopped) notify("Price queue stopped.");
      emit();
    },
    dismissToast(id) {
      state.toasts = state.toasts.filter((toast) => toast.id !== id);
      emit();
    },
    setAuthed(authed) {
      state.authed = authed;
      emit();
    },
    setKeyringAvailable(available) {
      state.keyringAvailable = available;
      emit();
    },
    async setSample(on) {
      state.sample = on;
      state.mode = on ? "fixture" : options.reader.mode;
      await tick();
    },
    async fixtureSetOpen(open) {
      activeReader().setOpen?.(open);
      await tick();
    },
    async fixtureAlter() {
      activeReader().alter?.();
      await tick();
    },
    exportVault(format) {
      return format === "csv" ? exportCsv(state.snapshot, state.prices) : exportJson(state.snapshot, state.prices);
    },
  };
}

export function emptyVault(): LeagueVault {
  return { snapshot: null, prices: {}, uniquePrices: {}, trialPrices: {} };
}
