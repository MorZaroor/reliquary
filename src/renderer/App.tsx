import { useCallback, useEffect, useRef, useState } from "react";
import { bridge } from "./bridge-client";
import { comparePriceDesc, formatDisplayQuote, formatTableQuote, formatWorthTotal, snapshotWorth, summarizeWorth, tabLabel } from "../core/format";
import type { AppState, Hotkeys, ItemSnapshot, PriceCurrency, PriceQuote, Settings, StashTab, Strategy, VaultView } from "../core/types";
import { displayName, ItemHover, ItemThumb, LineGroups, StashCell, type PriceDisplay } from "./itemCard";
import { guideById, guideTitleFromUrl, parseGuideUrl } from "../core/guides";
import type { SavedGuide } from "../core/types";
import { EconomyPage } from "./EconomyPage";
import { GuidePage } from "./GuidePage";
import { InventoryPage } from "./InventoryPage";
import { LivePage } from "./LivePage";
import { itemOnCurrencyTab } from "../core/market";
import { fragmentFolderPages, isFragmentFolderName, itemBelongsToFragmentFolder } from "../core/vaultFilter";
import { FragmentBoard } from "./fragmentBoard";
import { SpecialBoard, specialLayoutFor } from "./specialBoard";
import { fitCell, useStageBox } from "./stageBox";

const LIVE_WIP = true;

const api = bridge();

type PickEvent = { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean };
type ItemSelect = (id: string, event: PickEvent, order: string[]) => void;

export function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [page, setPage] = useState<"vault" | "settings" | "live" | "inventory" | "guides" | "economy">("vault");
  const [guideDraft, setGuideDraft] = useState("");
  const [addingGuide, setAddingGuide] = useState(false);
  const [guideError, setGuideError] = useState<string | null>(null);
  const [tabId, setTabId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [rarity, setRarity] = useState("any");
  const [priced, setPriced] = useState("any");
  const [minPrice, setMinPrice] = useState("");
  const [strategy, setStrategy] = useState<Strategy>("auto");
  const [hover, setHover] = useState<{ item: ItemSnapshot; x: number; y: number } | null>(null);
  const [tradeLeagues, setTradeLeagues] = useState<string[]>([]);
  const [leaguesRefreshing, setLeaguesRefreshing] = useState(false);
  const anchor = useRef<string | null>(null);

  useEffect(() => api.onState(setState), []);
  const refreshTradeLeagues = useCallback((refresh = false) => {
    setLeaguesRefreshing(true);
    void api
      .listTradeLeagues(refresh)
      .then(setTradeLeagues)
      .catch(() => setTradeLeagues([]))
      .finally(() => setLeaguesRefreshing(false));
  }, []);
  useEffect(() => {
    refreshTradeLeagues();
  }, [refreshTradeLeagues]);
  const showHover = useCallback((item: ItemSnapshot | null, x = 0, y = 0) => {
    setHover(item ? { item, x, y } : null);
  }, []);
  const pick = useCallback((id: string, event: PickEvent, order: string[]) => {
    const extend = event.ctrlKey || event.metaKey;
    if (event.shiftKey && anchor.current) {
      const start = order.indexOf(anchor.current);
      const end = order.indexOf(id);
      if (start >= 0 && end >= 0) {
        const [lo, hi] = start < end ? [start, end] : [end, start];
        const range = order.slice(lo, hi + 1);
        const ids = extend ? [...new Set([...(state?.selectedIds ?? []), ...range])] : range;
        void api.select(ids);
        return;
      }
    }
    if (!extend) anchor.current = id;
    void api.select([id], extend ? "toggle" : "replace");
  }, [state?.selectedIds]);
  useEffect(() => {
    setHover(null);
  }, [tabId, page, state?.settings.view]);
  useEffect(() => {
    if (!state || state.settings.notifications !== "desktop_sound") return;
    const latest = state.toasts.at(-1);
    if (!latest) return;
    const context = new AudioContext();
    const tone = context.createOscillator();
    const gain = context.createGain();
    tone.frequency.value = 440;
    gain.gain.value = 0.03;
    tone.connect(gain);
    gain.connect(context.destination);
    tone.start();
    tone.stop(context.currentTime + 0.12);
    return () => void context.close();
  }, [state?.toasts.at(-1)?.id, state?.settings.notifications]);

  if (!state) return <main className="boot">Opening the ledger…</main>;

  const tabs = state.snapshot?.tabs ?? [];
  const navTabs = tabs.filter((tab) => tab.kind !== "page" && tab.path.length === 0);
  const selectedTab = tabs.find((tab) => tab.id === tabId) ?? null;
  const activeTab = navTabs.find((tab) => tab.id === tabId)
    ?? navTabs.find((tab) => selectedTab?.path[0] === tab.name)
    ?? navTabs[0]
    ?? null;
  const fragmentFolder = isFragmentFolderName(activeTab?.name);
  const bossPages = fragmentFolderPages(tabs, activeTab);
  const folderPages = activeTab?.kind === "folder" ? tabs.filter((tab) => tab.kind !== "page" && tab.path[0] === activeTab.name) : [];
  const openPageIds = [...bossPages, ...folderPages].map((tab) => tab.id);
  const shownItems = presentItems(state.snapshot?.items ?? [], tabs);
  const folderItems = fragmentFolder && activeTab
    ? shownItems.filter((item) => itemBelongsToFragmentFolder(item, activeTab, bossPages))
    : shownItems;
  const items = filteredItems(folderItems, state, fragmentFolder ? null : activeTab?.id ?? null, query, rarity, priced, minPrice, fragmentFolder ? [] : openPageIds);
  const worthItems = (items: ItemSnapshot[]) => items.filter((item) => state.prices[item.priceKey] || !itemOnCurrencyTab(item, tabs));
  const whole = snapshotWorth(state.snapshot ? { ...state.snapshot, items: worthItems(shownItems) } : null, state.prices, Date.now(), state.settings.staleAfterHours);
  const tabItems = fragmentFolder && activeTab
    ? shownItems.filter((item) => itemBelongsToFragmentFolder(item, activeTab, bossPages))
    : shownItems.filter((item) => openPageIds.length ? openPageIds.includes(item.tabId) : !activeTab || item.tabId === activeTab.id);
  const tabWorth = summarizeWorth(worthItems(tabItems), state.prices, Date.now(), state.settings.staleAfterHours);
  const selected = shownItems.find((item) => item.instanceId === state.selectedIds.at(-1)) ?? null;
  const unpricedHere = tabItems.filter((item) => !itemOnCurrencyTab(item, tabs) && !state.prices[item.priceKey]).map((item) => item.instanceId);
  const unpricedAll = shownItems.filter((item) => !itemOnCurrencyTab(item, tabs) && !state.prices[item.priceKey]).map((item) => item.instanceId);
  const hoverQuote = hover ? state.prices[hover.item.priceKey] : undefined;
  const priceDisplay: PriceDisplay = {
    currency: state.settings.priceCurrency ?? "divine",
    rates: state.currencyRates ?? { exaltedPerDivine: null, chaosPerDivine: null },
  };
  const guides = state.settings.guides ?? [];
  const activeGuide = guideById(guides, state.settings.activeGuideId);

  function addGuide(raw: string) {
    const url = parseGuideUrl(raw);
    if (!url) {
      setGuideError("Paste a mobalytics.gg PoE 2 build link.");
      return;
    }
    const existing = guides.find((guide) => guide.url === url);
    if (existing) {
      setPage("guides");
      setAddingGuide(false);
      setGuideError(null);
      void api.updateSettings({ activeGuideId: existing.id });
      return;
    }
    const guide: SavedGuide = { id: crypto.randomUUID(), url, title: guideTitleFromUrl(url) };
    setPage("guides");
    setAddingGuide(false);
    setGuideDraft("");
    setGuideError(null);
    void api.updateSettings({ guides: [...guides, guide], activeGuideId: guide.id });
  }

  function closeGuide(id: string) {
    if (!state) return;
    void api.deleteGuide(id);
    const next = guides.filter((guide) => guide.id !== id);
    const activeGuideId = state.settings.activeGuideId === id ? next.at(-1)?.id ?? null : state.settings.activeGuideId;
    void api.updateSettings({ guides: next, activeGuideId });
  }

  return (
    <div className="app">
      <header>
        <div>
          <p className="mark">Reliquary</p>
          <h1>Stash ledger</h1>
        </div>
        <label className="league-field">
          League
          <span className="league-row">
            <select
              value={state.settings.league}
              onChange={(event) => void api.updateSettings({ league: event.target.value })}
            >
              {[...new Set([state.settings.league, ...tradeLeagues])].map((league) => (
                <option key={league} value={league}>{league}</option>
              ))}
            </select>
            <button
              type="button"
              className={`icon-button${leaguesRefreshing ? " spinning" : ""}`}
              aria-label="Refresh league list"
              title="Refresh league list"
              disabled={leaguesRefreshing}
              onClick={() => refreshTradeLeagues(true)}
            >
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
                <path
                  fill="currentColor"
                  d="M17.65 6.35A7.96 7.96 0 0 0 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08c-.82 2.33-3.04 4-5.65 4-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"
                />
              </svg>
            </button>
          </span>
        </label>
        <label className="price-currency-field">
          Prices
          <select
            value={priceDisplay.currency}
            onChange={(event) => void api.updateSettings({ priceCurrency: event.target.value as PriceCurrency })}
          >
            <option value="divine">Divine Orbs</option>
            <option value="exalted">Exalted Orbs</option>
            <option value="chaos">Chaos Orbs</option>
          </select>
        </label>
        <Status state={state} />
        <button className="primary" onClick={() => void api.scanNow()} disabled={state.scanning}>
          {state.scanning ? "Scanning" : "Scan stash"}
        </button>
        <button className={page === "vault" ? "on" : ""} onClick={() => setPage("vault")}>Vault</button>
        <button type="button" className={`wip${page === "live" ? " on" : ""}`} disabled={LIVE_WIP} title={LIVE_WIP ? "Live search is work in progress" : undefined}>
          Live {LIVE_WIP && <span className="wip-badge">WIP</span>}
        </button>
        <button className={page === "inventory" ? "on" : ""} onClick={() => setPage("inventory")}>Inventory</button>
        <button className={page === "guides" ? "on" : ""} onClick={() => setPage("guides")}>Guides</button>
        <button className={page === "economy" ? "on" : ""} onClick={() => setPage("economy")}>Economy</button>
        <button className={page === "settings" ? "on" : ""} onClick={() => setPage("settings")}>Settings</button>
      </header>
      {state.tradeGate?.active && (
        <div className="trade-gate-banner" role="alert">
          <div>
            <strong>Trade verification required</strong>
            <p className="muted">{state.tradeGate.detail ?? "Complete the Cloudflare check in the popup window."}</p>
          </div>
          <button type="button" onClick={() => void api.focusTradeChallenge()}>Show popup</button>
          <button type="button" onClick={() => void api.refreshTradeChallenge()}>Refresh</button>
          <button type="button" className="primary" onClick={() => void api.completeTradeChallenge()}>
            I finished
          </button>
        </div>
      )}
      {state.readerMessage && <Banner text={state.readerMessage} action="Preview with sample stash" onAction={() => void api.setSample(true)} />}
      {state.mode === "fixture" && (
        <div className="fixture-bar">
          <span>{state.sample ? "Sample stash. Nothing is read from the game." : "Sample mode. Open the stash, then scan."}</span>
          <button onClick={() => void api.fixtureSetOpen(!state.stashOpen)}>{state.stashOpen ? "Close sample stash" : "Open sample stash"}</button>
          <button onClick={() => void api.fixtureAlter()} disabled={!state.stashOpen}>Change sample stash</button>
          {state.sample && <button onClick={() => void api.setSample(false)}>Use live scanner</button>}
        </div>
      )}
      {page === "settings" ? (
        <Settings state={state} />
      ) : page === "inventory" ? (
        <InventoryPage state={state} />
      ) : page === "guides" ? (
        <div className="guides-page">
          <div className="guide-tabs">
            {guides.map((guide) => (
              <span key={guide.id} className={`guide-tab${state.settings.activeGuideId === guide.id ? " on" : ""}`}>
                <button type="button" onClick={() => void api.updateSettings({ activeGuideId: guide.id })}>
                  {guide.title}
                </button>
                <button type="button" aria-label={`Close ${guide.title}`} onClick={() => closeGuide(guide.id)}>×</button>
              </span>
            ))}
            <button type="button" onClick={() => { setAddingGuide((open) => !open); setGuideError(null); }}>Add guide</button>
            {addingGuide && (
              <form className="guide-add" onSubmit={(event) => { event.preventDefault(); addGuide(guideDraft); }}>
                <input
                  value={guideDraft}
                  placeholder="https://mobalytics.gg/poe-2/builds/…"
                  onChange={(event) => setGuideDraft(event.target.value)}
                  aria-label="Guide link"
                />
                <button type="submit" className="primary">Save</button>
              </form>
            )}
            {guideError && <span className="guide-error">{guideError}</span>}
          </div>
          {activeGuide ? (
            <GuidePage
              guide={activeGuide}
              onTitle={(title) => {
                if (title === activeGuide.title) return;
                void api.updateSettings({
                  guides: guides.map((guide) => guide.id === activeGuide.id ? { ...guide, title } : guide),
                });
              }}
            />
          ) : (
            <div className="guides-empty">
              <h2>Guides</h2>
              <p className="muted">Paste a Mobalytics PoE 2 build link. Reliquary keeps the guide on this machine.</p>
            </div>
          )}
        </div>
      ) : page === "economy" ? (
        <EconomyPage league={state.settings.league} />
      ) : page === "live" && !LIVE_WIP ? (
        <LivePage state={state} />
      ) : page === "live" ? (
        <div className="boot">Live search is not ready yet.</div>
      ) : (
        <div className="workspace">
          <aside>
            <Worth title="Whole stash" summary={whole} display={priceDisplay} />
            <Worth title={activeTab ? tabLabel(activeTab.path, activeTab.name) : "Tab"} summary={tabWorth} display={priceDisplay} />
            <nav>
              {navTabs.map((tab) => {
                const children = tab.kind === "folder" ? tabs.filter((entry) => entry.kind !== "page" && entry.path[0] === tab.name) : [];
                const unscanned = tab.kind === "folder" ? children.length === 0 || children.every((entry) => entry.scanned === false) : tab.scanned === false;
                return (
                  <button
                    key={tab.id}
                    className={`${tab.id === activeTab?.id ? "on" : ""} ${unscanned && tab.kind !== "folder" ? "dim" : ""}`}
                    onClick={() => setTabId(tab.id)}
                  >
                    <i className="swatch" style={{ background: tab.color || "#6b6258" }} />
                    {tab.name}
                  </button>
                );
              })}
              {!tabs.length && <p className="muted">No scan stored for this league.</p>}
            </nav>
          </aside>
          <section className="board-wrap">
            <div className="filters">
              <input placeholder="Name, base, or mod line" value={query} onChange={(event) => setQuery(event.target.value)} />
              <select value={rarity} onChange={(event) => setRarity(event.target.value)}>
                <option value="any">Any rarity</option>
                {["Currency", "Magic", "Rare", "Unique", "Normal"].map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
              <select value={priced} onChange={(event) => setPriced(event.target.value)}>
                <option value="any">Priced and unpriced</option>
                <option value="priced">Priced</option>
                <option value="unpriced">Unpriced</option>
                <option value="stale">Stale price</option>
              </select>
              <input placeholder="Min chaos" value={minPrice} onChange={(event) => setMinPrice(event.target.value)} />
              <div className="view-toggle">
                {(["grid", "table"] as VaultView[]).map((view) => (
                  <button key={view} className={state.settings.view === view ? "on" : ""} onClick={() => void api.updateSettings({ view })}>
                    {view}
                  </button>
                ))}
              </div>
            </div>
            <div className="price-actions">
              <label>
                Search
                <select value={strategy} onChange={(event) => setStrategy(event.target.value as Strategy)}>
                  <option value="auto">Auto</option>
                  <option value="ninja">poe.ninja</option>
                  <option value="trade_full">Trade, all lines</option>
                  <option value="trade_simple">Trade, broad</option>
                </select>
              </label>
              <button className="primary" disabled={!state.selectedIds.length} onClick={() => void api.enqueueItems(state.selectedIds, strategy)}>
                Price selected ({state.selectedIds.length})
              </button>
              <button disabled={!unpricedHere.length} onClick={() => void api.enqueueItems(unpricedHere, strategy)}>
                Price this stash ({unpricedHere.length})
              </button>
              <button disabled={!unpricedAll.length} onClick={() => void api.enqueueItems(unpricedAll, strategy)}>
                Price every unpriced ({unpricedAll.length})
              </button>
              <button type="button" onClick={() => void api.refreshKnownUniques()}>
                Refresh unique prices
              </button>
              <p className="muted hint">Ctrl-click adds items. Shift-click selects the range. A red frame is an item with no price yet.</p>
            </div>
            <div className="board-stage">
              {state.settings.view === "grid" && activeTab && specialLayoutFor(activeTab) ? (
                <SpecialBoard tab={activeTab} items={items} prices={state.prices} selected={state.selectedIds} onSelect={pick} onHover={showHover} display={priceDisplay} />
              ) : fragmentFolder && state.settings.view === "grid" ? (
                <FragmentBoard pages={bossPages} items={items} prices={state.prices} selected={state.selectedIds} onSelect={pick} onHover={showHover} />
              ) : fragmentFolder && items.length === 0 ? (
                <Unscanned tab={activeTab} scanning={state.scanning} />
              ) : activeTab?.kind === "folder" && state.settings.view === "grid" ? (
                <FolderBoard pages={folderPages} items={items} prices={state.prices} selected={state.selectedIds} scanning={state.scanning} onSelect={pick} onHover={showHover} display={priceDisplay} />
              ) : activeTab?.kind === "folder" ? (
                <Table items={items} state={state} onSelect={pick} onHover={showHover} />
              ) : activeTab && activeTab.scanned === false ? (
                <Unscanned tab={activeTab} scanning={state.scanning} />
              ) : state.settings.view === "grid" && activeTab ? (
                <Grid tab={activeTab} items={items} prices={state.prices} selected={state.selectedIds} onSelect={pick} onHover={showHover} display={priceDisplay} />
              ) : (
                <Table items={items} state={state} onSelect={pick} onHover={showHover} />
              )}
            </div>
          </section>
          <aside className="detail">
            {selected ? <Detail item={selected} state={state} strategy={strategy} setStrategy={setStrategy} /> : <p className="muted">Select an item to read its lines and price it.</p>}
            <Queue state={state} />
          </aside>
        </div>
      )}
      {hover && <ItemHover item={hover.item} x={hover.x} y={hover.y} price={hoverQuote ? formatDisplayQuote(hoverQuote, priceDisplay.currency, priceDisplay.rates) : null} />}
      <footer>
        {state.toasts.map((toast) => (
          <button key={toast.id} className="toast" onClick={() => void api.dismissToast(toast.id)}>
            {toast.text}
          </button>
        ))}
      </footer>
    </div>
  );
}

function Status({ state }: { state: AppState }) {
  const label = !state.stashOpen ? "Stash closed" : state.dirty ? "Stash changed" : state.snapshot ? "Scan matches stash" : "Stash open";
  return <p className={`status ${state.dirty ? "dirty" : state.stashOpen ? "open" : ""}`}>{label}{state.authed ? " · trade signed in" : ""}</p>;
}

function Banner({ text, action, onAction }: { text: string; action: string; onAction: () => void }) {
  return (
    <div className="banner">
      <p>{text}</p>
      <button onClick={onAction}>{action}</button>
    </div>
  );
}

function Unscanned({ tab, scanning }: { tab: StashTab; scanning: boolean }) {
  return (
    <div className="unscanned">
      <p>Not scanned yet</p>
      <button className="primary" onClick={() => void api.scanNow()} disabled={scanning}>
        {scanning ? "Scanning" : "Scan now"}
      </button>
      <p className="muted">{tab.name === "Frags/Tablets" || tab.name === "Boss/Tablets" ? "Open Fragments, Tablets, or Trials in that stash, then scan. Each page you have opened this session is read. Tabs are not switched." : "Reads every stash page already opened in this session. It does not switch tabs."}</p>
    </div>
  );
}

function Worth({ title, summary, display }: { title: string; summary: ReturnType<typeof snapshotWorth>; display: PriceDisplay }) {
  return (
    <div className="worth">
      <h2>{title}</h2>
      <strong>{summary.priced ? formatWorthTotal(summary.divine, display.currency, display.rates) : "No prices yet"}</strong>
      <span>{summary.priced} priced · {summary.unpriced} unpriced · {summary.stale} stale{summary.complete ? "" : " · partial"}</span>
    </div>
  );
}

function FolderBoard({
  pages,
  items,
  prices,
  selected,
  scanning,
  onSelect,
  onHover,
  display,
}: {
  pages: StashTab[];
  items: ItemSnapshot[];
  prices: Record<string, PriceQuote>;
  selected: string[];
  scanning: boolean;
  onSelect: ItemSelect;
  onHover: (item: ItemSnapshot | null, x?: number, y?: number) => void;
  display: PriceDisplay;
}) {
  if (!pages.length) {
    return (
      <div className="unscanned">
        <p>Not scanned yet</p>
        <button className="primary" onClick={() => void api.scanNow()} disabled={scanning}>
          {scanning ? "Scanning" : "Scan now"}
        </button>
      </div>
    );
  }
  return (
    <div className="folder-pages">
      {pages.map((page) => (
        <section key={page.id} className="folder-page">
          <h3>{page.name}</h3>
          {page.scanned === false ? (
            <p className="muted">Not scanned yet</p>
          ) : (
            <Grid tab={page} items={items} prices={prices} selected={selected} onSelect={onSelect} onHover={onHover} fit={false} display={display} />
          )}
        </section>
      ))}
    </div>
  );
}

function Grid({
  tab,
  items,
  prices,
  selected,
  onSelect,
  onHover,
  fit = true,
  display,
}: {
  tab: StashTab;
  items: ItemSnapshot[];
  prices: Record<string, PriceQuote>;
  selected: string[];
  onSelect: ItemSelect;
  onHover: (item: ItemSnapshot | null, x?: number, y?: number) => void;
  fit?: boolean;
  display: PriceDisplay;
}) {
  const { ref, box } = useStageBox();
  const cols = Math.max(1, tab.cols);
  const rows = Math.max(1, tab.rows);
  const visibleRows = rows > 16 ? 12 : rows;
  const size = fit ? fitCell(box.width, box.height, cols, visibleRows) : 36;
  const placed = items.filter((item) => item.tabId === tab.id).sort((a, b) => a.y - b.y || a.x - b.x);
  const order = placed.map((item) => item.instanceId);
  useEffect(() => () => onHover(null), [onHover, tab.id]);
  return (
    <div className="board-fit" ref={ref} onMouseLeave={() => onHover(null)}>
      <div className="board" style={{ width: cols * size, height: rows * size, backgroundSize: `${size}px ${size}px` }}>
        {placed.map((item) => (
          <StashCell
            key={item.instanceId}
            item={item}
            prices={prices}
            selected={selected.includes(item.instanceId)}
            compact={size < 48}
            display={display}
            style={{ left: item.x * size, top: item.y * size, width: item.w * size - 4, height: item.h * size - 4 }}
            onClick={(event) => onSelect(item.instanceId, event, order)}
            onHover={(x, y) => onHover(item, x, y)}
          />
        ))}
      </div>
    </div>
  );
}

function Table({ items, state, onSelect, onHover }: { items: ItemSnapshot[]; state: AppState; onSelect: ItemSelect; onHover: (item: ItemSnapshot | null, x?: number, y?: number) => void }) {
  const rows = [...items].sort((a, b) => comparePriceDesc(state.prices[a.priceKey], state.prices[b.priceKey]) || displayName(a).localeCompare(displayName(b)));
  const order = rows.map((item) => item.instanceId);
  return (
    <table>
      <thead>
        <tr>
          <th>Tab</th><th>Item</th><th>Rarity</th><th>ilvl</th><th>Lines</th><th>Price</th><th></th>
        </tr>
      </thead>
      <tbody>
        {rows.map((item) => {
          const quote = state.prices[item.priceKey];
          const stale = quote ? Date.now() - Date.parse(quote.pricedAt) > state.settings.staleAfterHours * 3600_000 : false;
          return (
            <tr
              key={item.instanceId}
              className={`${quote || itemOnCurrencyTab(item, state.snapshot?.tabs ?? []) ? "" : "unpriced"} ${state.selectedIds.includes(item.instanceId) ? "selected" : ""} ${stale ? "stale" : ""}`}
              onClick={(event) => onSelect(item.instanceId, event, order)}
              onMouseEnter={(event) => onHover(item, event.clientX, event.clientY)}
              onMouseMove={(event) => onHover(item, event.clientX, event.clientY)}
              onMouseLeave={() => onHover(null)}
            >
              <td>{tabLabel(item.tabPath, item.tabName)}</td>
              <td className="item-name"><span className="item-line"><ItemThumb item={item} />{displayName(item)}</span></td>
              <td className={`rarity-${item.rarity.toLowerCase()}`}>{item.rarity}</td>
              <td>{item.ilvl || "—"}</td>
              <td>{item.lines.length}</td>
              <td>{quote ? formatTableQuote(quote, item.stackSize, state.settings.priceCurrency ?? "divine", state.currencyRates ?? { exaltedPerDivine: null, chaosPerDivine: null }) : itemOnCurrencyTab(item, state.snapshot?.tabs ?? []) ? "—" : "Unpriced"}</td>
              <td>
                {item.tradeUrl && (
                  <button
                    onClick={(event) => {
                      event.stopPropagation();
                      void api.openExternal(item.tradeUrl!);
                    }}
                  >
                    Search
                  </button>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Detail({ item, state, strategy, setStrategy }: { item: ItemSnapshot; state: AppState; strategy: Strategy; setStrategy: (value: Strategy) => void }) {
  const quote = state.prices[item.priceKey];
  return (
    <article>
      <p className={`rarity-${item.rarity.toLowerCase()}`}>{item.rarity}</p>
      <h2><ItemThumb item={item} />{displayName(item)}</h2>
      <p className="muted">{displayName(item) === item.baseType || item.baseType === "Generic Augment" ? displayName(item) : item.baseType} · {tabLabel(item.tabPath, item.tabName)} · ilvl {item.ilvl || "—"}{item.corrupted ? " · corrupted" : ""}</p>
      <LineGroups item={item} />
      <p className="price">{quote ? formatDisplayQuote(quote, state.settings.priceCurrency ?? "divine", state.currencyRates ?? { exaltedPerDivine: null, chaosPerDivine: null }) : itemOnCurrencyTab(item, state.snapshot?.tabs ?? []) ? "Currency tab" : "Not priced"}</p>
      {(item.tradeUrl ?? quote?.tradeUrl) && (
        <button onClick={() => void api.openExternal((item.tradeUrl ?? quote?.tradeUrl)!)}>Open trade search</button>
      )}
      {quote?.note && <p className="muted">{quote.note}</p>}
      <label>
        Search
        <select value={strategy} onChange={(event) => setStrategy(event.target.value as Strategy)}>
          <option value="auto">Auto</option>
          <option value="ninja">poe.ninja</option>
          <option value="trade_full">Trade, all lines</option>
          <option value="trade_simple">Trade, broad</option>
        </select>
      </label>
      <button className="primary" onClick={() => void api.enqueueSelected(strategy)}>Price selected</button>
    </article>
  );
}

function Queue({ state }: { state: AppState }) {
  if (!state.queue.length) return null;
  const active = state.queue.some((job) => job.status === "waiting" || job.status === "running");
  return (
    <div className="queue">
      <header>
        <h2>Price queue</h2>
        {active && <button onClick={() => void api.cancelQueue()}>Stop</button>}
      </header>
      {state.queue.map((job) => (
        <p key={job.id} className={job.status}>{job.name} · {job.status === "stopped" ? "stopped" : job.status}{job.error ? ` · ${job.error}` : ""}</p>
      ))}
    </div>
  );
}

function Settings({ state }: { state: AppState }) {
  const settings = state.settings;
  return (
    <form className="settings" onSubmit={(event) => event.preventDefault()}>
      <label>When to scan
        <select value={settings.scanMode} onChange={(event) => void api.updateSettings({ scanMode: event.target.value as AppState["settings"]["scanMode"] })}>
          <option value="manual">Only when I press Scan</option>
          <option value="on_open">When the stash opens</option>
          <option value="on_open_notify_dirty">When it opens, then tell me if it changes</option>
          <option value="on_open_and_dirty">When it opens and again whenever it changes</option>
        </select>
      </label>
      <label>Poll interval (ms)
        <input type="number" min={1000} value={settings.pollIntervalMs} onChange={(event) => void api.updateSettings({ pollIntervalMs: Number(event.target.value) })} />
      </label>
      <label>Price pacing
        <select value={settings.rateMode} onChange={(event) => void api.updateSettings({ rateMode: event.target.value as AppState["settings"]["rateMode"] })}>
          <option value="conservative">Conservative</option>
          <option value="balanced">Balanced</option>
          <option value="custom">Custom delay</option>
        </select>
      </label>
      <label>Custom delay (ms)
        <input type="number" min={0} value={settings.customDelayMs} onChange={(event) => void api.updateSettings({ customDelayMs: Number(event.target.value) })} />
      </label>
      <label>Default search
        <select value={settings.defaultStrategy} onChange={(event) => void api.updateSettings({ defaultStrategy: event.target.value as Strategy })}>
          <option value="auto">Auto</option>
          <option value="ninja">poe.ninja</option>
          <option value="trade_full">Trade, all lines</option>
          <option value="trade_simple">Trade, broad</option>
        </select>
      </label>
      <label>Stale after (hours)
        <input type="number" min={1} value={settings.staleAfterHours} onChange={(event) => void api.updateSettings({ staleAfterHours: Number(event.target.value) })} />
      </label>
      <label>Inventory watch
        <select value={settings.inventoryWatch} onChange={(event) => void api.updateSettings({ inventoryWatch: event.target.value as Settings["inventoryWatch"] })}>
          <option value="off">Off</option>
          <option value="auto_map">On</option>
        </select>
      </label>
      <label>Notifications
        <select value={settings.notifications} onChange={(event) => void api.updateSettings({ notifications: event.target.value as AppState["settings"]["notifications"] })}>
          <option value="in_app">In the app</option>
          <option value="desktop">Desktop notification</option>
          <option value="desktop_sound">Desktop notification and sound</option>
        </select>
      </label>
      <label>Startup
        <select value={settings.lifecycle} onChange={(event) => void api.updateSettings({ lifecycle: event.target.value as AppState["settings"]["lifecycle"] })}>
          <option value="manual">I start Reliquary</option>
          <option value="session">Start when Desktop Mode logs in</option>
          <option value="with_game">Start at login and stay quiet until the game is open</option>
        </select>
      </label>
      <label className="check"><input type="checkbox" checked={settings.separateLeagueDatabases} onChange={(event) => void api.updateSettings({ separateLeagueDatabases: event.target.checked })} /> Separate database per league</label>
      <fieldset>
        <legend>Hotkeys</legend>
        <Hotkey label="Scan" name="forceScan" hotkeys={settings.hotkeys} />
        <Hotkey label="Show or hide" name="toggleWindow" hotkeys={settings.hotkeys} />
        <Hotkey label="Price selection" name="priceSelection" hotkeys={settings.hotkeys} />
        <Hotkey label="Hide" name="panicHide" hotkeys={settings.hotkeys} />
      </fieldset>
      <div className="row">
        <button onClick={() => void api.login()}>{state.authed ? "Trade session saved" : "Sign in to trade"}</button>
        <button onClick={() => void api.logout()}>Forget trade session</button>
        <button onClick={() => download(state, "json")}>Export JSON</button>
        <button onClick={() => download(state, "csv")}>Export CSV</button>
      </div>
      <p className="muted">
        Trade login is saved between restarts in the OS keyring or an encrypted file in your Reliquary data folder.
        {" "}
        {state.keyringAvailable == null ? "Checking secure storage…" : state.keyringAvailable ? "Secure storage is available." : "Secure storage was unavailable at last check — sign in once; Reliquary still tries to restore the session on launch."}
      </p>
    </form>
  );
}

function Hotkey({ label, name, hotkeys }: { label: string; name: keyof Hotkeys; hotkeys: Hotkeys }) {
  return (
    <label>
      {label}
      <input value={hotkeys[name]} onChange={(event) => void api.updateSettings({ hotkeys: { ...hotkeys, [name]: event.target.value } })} />
    </label>
  );
}

async function download(state: AppState, format: "json" | "csv") {
  const body = await api.exportVault(format);
  const blob = new Blob([body], { type: format === "json" ? "application/json" : "text/csv" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `reliquary-${state.settings.league}.${format}`;
  link.click();
  URL.revokeObjectURL(url);
}

function cellKey(item: ItemSnapshot): string {
  const mods = [...item.implicits, ...item.lines].map((line) => `${line.text}:${line.values.join(",")}`).join("\n");
  return [item.baseType, item.name, item.rarity, item.ilvl, item.x, item.y, mods].join("\0");
}

function looksLikeWaystone(item: ItemSnapshot): boolean {
  return /waystone|map|tablet/i.test(`${item.itemClass} ${item.baseType} ${item.name}`);
}

function presentItems(items: ItemSnapshot[], tabs: StashTab[]): ItemSnapshot[] {
  const byTab = new Map<string, ItemSnapshot[]>();
  for (const item of items) {
    const list = byTab.get(item.tabId) ?? [];
    list.push(item);
    byTab.set(item.tabId, list);
  }
  const hidden = new Set<string>();
  for (const [tabId, tabItems] of byTab) {
    const keys = tabItems.map(cellKey);
    for (const [otherId, otherItems] of byTab) {
      if (otherId === tabId || otherItems.length <= tabItems.length) continue;
      const other = new Set(otherItems.map(cellKey));
      if (keys.every((key) => other.has(key))) {
        for (const item of tabItems) hidden.add(item.instanceId);
        break;
      }
    }
  }
  const waystoneTabs = new Set(tabs.filter((tab) => tab.name.trim().toLowerCase() === "waystones").map((tab) => tab.id));
  return items.filter((item) => !hidden.has(item.instanceId) && !(waystoneTabs.has(item.tabId) && !looksLikeWaystone(item)));
}

function filteredItems(items: ItemSnapshot[], state: AppState, tabId: string | null, query: string, rarity: string, priced: string, minPrice: string, pageIds: string[] = []): ItemSnapshot[] {
  const needle = query.trim().toLowerCase();
  const minimum = Number(minPrice);
  const pages = new Set(pageIds);
  return items.filter((item) => {
    if (tabId && item.tabId !== tabId && !pages.has(item.tabId)) return false;
    if (rarity !== "any" && item.rarity.toLowerCase() !== rarity.toLowerCase()) return false;
    const quote = state.prices[item.priceKey];
    const stale = quote ? Date.now() - Date.parse(quote.pricedAt) > state.settings.staleAfterHours * 3600_000 : false;
    if (priced === "priced" && !quote) return false;
    if (priced === "unpriced" && (quote || itemOnCurrencyTab(item, state.snapshot?.tabs ?? []))) return false;
    if (priced === "stale" && !stale) return false;
    if (minPrice && (!quote || (quote.chaos ?? 0) < minimum)) return false;
    if (!needle) return true;
    const haystack = [item.name, item.baseType, item.itemClass, ...item.lines.map((line) => line.text), ...item.implicits.map((line) => line.text)].join(" ").toLowerCase();
    return haystack.includes(needle);
  });
}
