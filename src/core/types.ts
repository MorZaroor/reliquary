export type ScanMode = "manual" | "on_open" | "on_open_and_dirty" | "on_open_notify_dirty";
export type RateMode = "conservative" | "balanced" | "custom";
export type Strategy = "auto" | "ninja" | "trade_full" | "trade_simple";
export type ResolvedStrategy = Exclude<Strategy, "auto">;
export type NotificationMode = "in_app" | "desktop" | "desktop_sound";
export type LifecycleMode = "manual" | "session" | "with_game";
export type VaultView = "grid" | "table";
export type PriceCurrency = "divine" | "exalted" | "chaos";
export type InventoryWatchMode = "off" | "auto_map";
export type ItemIcon = "tablet" | "currency" | "gear" | "unique" | "gem" | "map";
export type Confidence = "high" | "medium" | "low";
export type PriceSource = "ninja" | "trade2" | "fixture";

export interface Hotkeys {
  forceScan: string;
  toggleWindow: string;
  priceSelection: string;
  panicHide: string;
}

export interface Settings {
  scanMode: ScanMode;
  pollIntervalMs: number;
  rateMode: RateMode;
  customDelayMs: number;
  league: string;
  separateLeagueDatabases: boolean;
  defaultStrategy: Strategy;
  hotkeys: Hotkeys;
  notifications: NotificationMode;
  lifecycle: LifecycleMode;
  staleAfterHours: number;
  view: VaultView;
  liveSearches: LiveSearch[];
  inventoryWatch: InventoryWatchMode;
  inventoryDropThreshold: number;
  /** Bag cells the user marked so they are never price-checked. Stored as `x,y`. */
  inventoryIgnoredCells: string[];
  guides: SavedGuide[];
  activeGuideId: string | null;
  /** Orb used when Vault and Inventory show a divine price. */
  priceCurrency: PriceCurrency;
}

export interface LiveSearch {
  id: string;
  name: string;
  url: string;
  /** How many new listings to fetch automatically before the list is cleared. */
  fetchLimit: number;
}

export interface SavedGuide {
  id: string;
  url: string;
  title: string;
}

export interface LiveHit {
  id: string;
  searchId: string;
  searchName: string;
  listingId: string;
  itemName: string;
  price: string;
  ilvl: number | null;
  lines: string[];
  token: string | null;
  fetched: boolean;
  at: string;
}

export interface LiveStatus {
  searchId: string;
  status: "connecting" | "live" | "error" | "stopped";
  detail?: string;
}

export type LineGroup = "implicit" | "prefix" | "suffix" | "explicit" | "enchant";

export interface ItemLine {
  text: string;
  values: number[];
  tier?: number;
  crafted?: boolean;
  group?: LineGroup;
}

export interface ItemSnapshot {
  instanceId: string;
  priceKey: string;
  tabId: string;
  tabName: string;
  tabPath: string[];
  x: number;
  y: number;
  w: number;
  h: number;
  name: string;
  baseType: string;
  rarity: string;
  itemClass: string;
  ilvl: number;
  stackSize: number;
  identified: boolean;
  corrupted: boolean;
  implicits: ItemLine[];
  lines: ItemLine[];
  icon: ItemIcon;
  tradeUrl?: string;
  /** Printed Area Level on Djinn Barya and Inscribed Ultimatum. */
  areaLevel?: number;
  /** Printed Number of Trials, read from the item. */
  trials?: number;
  /** Deadly, Victorious, or Cowardly when an Inscribed Ultimatum shows one. */
  ultimatumHint?: "Deadly" | "Victorious" | "Cowardly";
}

export interface StashTab {
  id: string;
  name: string;
  path: string[];
  cols: number;
  rows: number;
  color?: string;
  kind?: string;
  scanned?: boolean;
}

export interface StashSnapshot {
  id: string;
  league: string;
  capturedAt: string;
  tabs: StashTab[];
  items: ItemSnapshot[];
}

export interface PriceQuote {
  priceKey: string;
  source: PriceSource;
  strategy: ResolvedStrategy;
  amount: number;
  currency: string;
  unitAmount: number;
  divine: number | null;
  exalted: number | null;
  chaos: number | null;
  confidence: Confidence;
  listingCount: number;
  tradeUrl?: string;
  linesUsed: string[];
  linesSkipped: string[];
  pricedAt: string;
  note?: string;
}

export interface QueueJob {
  id: string;
  instanceId: string;
  name: string;
  strategy: ResolvedStrategy;
  status: "waiting" | "running" | "done" | "error" | "stopped";
  error?: string;
  lane?: "stash" | "inventory";
}

export interface Toast {
  id: string;
  text: string;
  at: string;
}

export interface TradeGateState {
  active: boolean;
  detail?: string;
  triggerUrl?: string;
}

export interface InventoryState {
  watching: boolean;
  inMap: boolean | null;
  stashUiOpen: boolean;
  snapshot: StashSnapshot | null;
  removedHistory: ItemSnapshot[];
  message: string | null;
  forcePending: boolean;
}

export interface AppState {
  settings: Settings;
  mode: "fixture" | "linux";
  sample: boolean;
  stashOpen: boolean;
  readerMessage: string | null;
  scanning: boolean;
  dirty: boolean;
  lastScanAt: string | null;
  snapshot: StashSnapshot | null;
  removed: ItemSnapshot[];
  prices: Record<string, PriceQuote>;
  queue: QueueJob[];
  selectedIds: string[];
  authed: boolean;
  keyringAvailable: boolean | null;
  toasts: Toast[];
  leagues: string[];
  tradeGate?: TradeGateState;
  inventory: InventoryState;
  /** League Currency rates used to convert a displayed divine price. */
  currencyRates: { exaltedPerDivine: number | null; chaosPerDivine: number | null };
}

export interface StashDiff {
  added: ItemSnapshot[];
  removed: ItemSnapshot[];
  changed: ItemSnapshot[];
  dirty: boolean;
}

export const DEFAULT_HOTKEYS: Hotkeys = {
  forceScan: "CommandOrControl+Alt+R",
  toggleWindow: "CommandOrControl+Alt+V",
  priceSelection: "CommandOrControl+Alt+P",
  panicHide: "CommandOrControl+Alt+H",
};

export const DEFAULT_SETTINGS: Settings = {
  scanMode: "on_open_notify_dirty",
  pollIntervalMs: 3000,
  rateMode: "balanced",
  customDelayMs: 2000,
  league: "Standard",
  separateLeagueDatabases: false,
  defaultStrategy: "auto",
  hotkeys: DEFAULT_HOTKEYS,
  notifications: "in_app",
  lifecycle: "manual",
  staleAfterHours: 6,
  view: "grid",
  liveSearches: [],
  inventoryWatch: "auto_map",
  inventoryDropThreshold: 2,
  inventoryIgnoredCells: [],
  guides: [],
  activeGuideId: null,
  priceCurrency: "divine",
};

export const DEFAULT_INVENTORY_STATE: InventoryState = {
  watching: false,
  inMap: null,
  stashUiOpen: false,
  snapshot: null,
  removedHistory: [],
  message: null,
  forcePending: false,
};
