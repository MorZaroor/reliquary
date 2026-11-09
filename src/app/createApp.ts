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
import { DEFAULT_SETTINGS } from "../core/types.js";
import type { Pricer } from "../pricing/pricer.js";
import { FixtureSource } from "../reader/fixtureSource.js";
import type { StashSource } from "../reader/source.js";

export interface LeagueVault {
  snapshot: StashSnapshot | null;
  prices: Record<string, PriceQuote>;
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
}

function tabKey(path: string[], name: string): string {
  return [...path, name].join("\0");
}

function isLiveIndex(snapshot: StashSnapshot | null): boolean {
  return !!snapshot && snapshot.tabs.length >= 8 && snapshot.tabs.some((tab) => !!tab.color);
}

function mergeSnapshots(previous: StashSnapshot | null, incoming: StashSnapshot): StashSnapshot {
  if (!previous || !isLiveIndex(previous) || !isLiveIndex(incoming)) return incoming;
  const prevByKey = new Map(previous.tabs.map((tab) => [tabKey(tab.path, tab.name), tab]));
  const tabs = incoming.tabs.map((tab) => {
    const old = prevByKey.get(tabKey(tab.path, tab.name));
    if (tab.scanned || !old?.scanned) return tab;
    return { ...tab, scanned: true, cols: old.cols || tab.cols, rows: old.rows || tab.rows };
  });
  const scannedNow = new Set(
    incoming.tabs.filter((tab) => tab.scanned).map((tab) => tabKey(tab.path, tab.name)),
  );
  const idByKey = new Map(tabs.map((tab) => [tabKey(tab.path, tab.name), tab.id]));
  const kept = previous.items.flatMap((item) => {
    const key = tabKey(item.tabPath, item.tabName);
    if (scannedNow.has(key) || !idByKey.has(key)) return [];
    const tabId = idByKey.get(key);
    if (!tabId) return [];
    return tabId === item.tabId ? [item] : [{ ...item, tabId }];
  });
  return { ...incoming, tabs, items: [...kept, ...incoming.items] };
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
  const listeners = new Set<(state: AppState) => void>();
  const sampleReader = new FixtureSource(() => state.settings.league);
  const activeReader = () => (state.sample ? sampleReader : options.reader);

  const state: AppState = {
    settings: structuredClone(options.settings ?? DEFAULT_SETTINGS),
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
    });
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
    if (message === "Scan finished" && isLiveIndex(snapshot) && readNow.length === 0) {
      notify("The page open in game is not read yet. Open that stash page, then scan. Nothing was switched.");
      return;
    }
    const where = readNow.length > 3 ? ` Read ${readNow.length} stashes.` : readNow.length ? ` Read ${readNow.join(", ")}.` : "";
    notify(`${message}.${where} ${stamped.items.length} items.`);
  }

  async function scanNow(): Promise<void> {
    if (!seen) {
      notify(state.readerMessage ?? "Open your stash in game, then scan.");
      emit();
      return;
    }
    state.scanning = true;
    emit();
    try {
      await apply(seen, "Scan finished");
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
        state.snapshot = { ...current, tabs: quiet.tabs };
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
      ticking = false;
    }
  }

  async function pump(): Promise<void> {
    if (pumping) return;
    pumping = true;
    cancel = false;
    try {
      while (!cancel) {
        const job = state.queue.find((entry) => entry.status === "waiting");
        if (!job) break;
        job.status = "running";
        emit();
        const item = state.snapshot?.items.find((entry) => entry.instanceId === job.instanceId);
        if (!item) {
          job.status = "error";
          job.error = "That item is no longer in the scanned stash.";
          emit();
          continue;
        }
        try {
          if (cancel) break;
          activeAbort = new AbortController();
          const quote = await options.pricer.price(item, {
            league: state.settings.league,
            strategy: job.strategy,
            authed: state.authed,
            signal: activeAbort.signal,
            beforeRequest: async () => {
              if (cancel || activeAbort?.signal.aborted) throw new DOMException("The price check was stopped.", "AbortError");
              const ready = await limiter.waitTurn();
              if (!ready || cancel || activeAbort?.signal.aborted) throw new DOMException("The price check was stopped.", "AbortError");
              if (job.error?.startsWith("Waiting ")) job.error = undefined;
            },
            noteResponse: (headers) => limiter.noteHeaders(headers),
          });
          if (cancel) break;
          state.prices = { ...state.prices, [item.priceKey]: quote };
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
      };
      limiter.configure(state.settings.rateMode, state.settings.customDelayMs);
      if (!state.leagues.includes(state.settings.league)) {
        state.leagues = [...state.leagues, state.settings.league];
      }
      await options.saveSettings?.(state.settings);
      if (state.settings.league !== previousLeague) await hydrate(state.settings.league);
      if (timer) {
        clearInterval(timer);
        timer = setInterval(() => void tick(), state.settings.pollIntervalMs);
      }
      emit();
    },
    scanNow,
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
      const items = (state.snapshot?.items ?? []).filter((item) => wanted.has(item.instanceId) && !pending.has(item.instanceId));
      if (!items.length) {
        notify(ids.length ? "Those items are already waiting in the price queue." : "Select at least one item in the vault.");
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
  return { snapshot: null, prices: {} };
}
