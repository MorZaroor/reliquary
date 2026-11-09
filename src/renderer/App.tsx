import { useCallback, useEffect, useRef, useState } from "react";
import { bridge } from "./bridge-client";
import { comparePriceDesc, formatQuote, snapshotWorth, summarizeWorth, tabLabel } from "../core/format";
import type { AppState, Hotkeys, ItemLine, ItemSnapshot, LineGroup, PriceQuote, StashTab, Strategy, VaultView } from "../core/types";
import { itemArt } from "./itemIcons";

const api = bridge();

type PickEvent = { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean };
type ItemSelect = (id: string, event: PickEvent, order: string[]) => void;

export function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [page, setPage] = useState<"vault" | "settings">("vault");
  const [tabId, setTabId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [rarity, setRarity] = useState("any");
  const [priced, setPriced] = useState("any");
  const [minPrice, setMinPrice] = useState("");
  const [strategy, setStrategy] = useState<Strategy>("auto");
  const [hover, setHover] = useState<{ item: ItemSnapshot; x: number; y: number } | null>(null);
  const [tradeLeagues, setTradeLeagues] = useState<string[]>([]);
  const anchor = useRef<string | null>(null);

  useEffect(() => api.onState(setState), []);
  useEffect(() => {
    void api.listTradeLeagues().then(setTradeLeagues).catch(() => setTradeLeagues([]));
  }, []);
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
  const navTabs = tabs.filter((tab) => tab.kind !== "page");
  const activeTab = navTabs.find((tab) => tab.id === tabId) ?? navTabs[0] ?? null;
  const bossPages = activeTab?.name === "Boss/Tablets" ? tabs.filter((tab) => tab.kind === "page" && tab.path[0] === "Boss/Tablets") : [];
  const items = filteredItems(state, activeTab?.id ?? null, query, rarity, priced, minPrice, bossPages.map((tab) => tab.id));
  const whole = snapshotWorth(state.snapshot, state.prices, Date.now(), state.settings.staleAfterHours);
  const tabItems = state.snapshot?.items.filter((item) => bossPages.length ? bossPages.some((tab) => tab.id === item.tabId) : !activeTab || item.tabId === activeTab.id) ?? [];
  const tabWorth = summarizeWorth(tabItems, state.prices, Date.now(), state.settings.staleAfterHours);
  const selected = state.snapshot?.items.find((item) => item.instanceId === state.selectedIds.at(-1)) ?? null;
  const unpricedHere = tabItems.filter((item) => !state.prices[item.priceKey]).map((item) => item.instanceId);
  const unpricedAll = (state.snapshot?.items ?? []).filter((item) => !state.prices[item.priceKey]).map((item) => item.instanceId);
  const hoverQuote = hover ? state.prices[hover.item.priceKey] : undefined;

  return (
    <div className="app">
      <header>
        <div>
          <p className="mark">Reliquary</p>
          <h1>Stash ledger</h1>
        </div>
        <label>
          League
          <select
            value={state.settings.league}
            onChange={(event) => void api.updateSettings({ league: event.target.value })}
          >
            {[...new Set([state.settings.league, ...tradeLeagues])].map((league) => (
              <option key={league} value={league}>{league}</option>
            ))}
          </select>
        </label>
        <Status state={state} />
        <button className="primary" onClick={() => void api.scanNow()} disabled={state.scanning}>
          {state.scanning ? "Scanning" : "Scan stash"}
        </button>
        <button className={page === "vault" ? "on" : ""} onClick={() => setPage("vault")}>Vault</button>
        <button className={page === "settings" ? "on" : ""} onClick={() => setPage("settings")}>Settings</button>
      </header>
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
      ) : (
        <div className="workspace">
          <aside>
            <Worth title="Whole stash" summary={whole} />
            <Worth title={activeTab ? tabLabel(activeTab.path, activeTab.name) : "Tab"} summary={tabWorth} />
            <nav>
              {navTabs.map((tab) => (
                <button
                  key={tab.id}
                  className={`${tab.id === activeTab?.id ? "on" : ""} ${tab.scanned === false && tab.kind !== "folder" ? "dim" : ""} ${tab.path.length ? "child" : ""}`}
                  onClick={() => setTabId(tab.id)}
                >
                  <i className="swatch" style={{ background: tab.color || "#6b6258" }} />
                  {tabLabel(tab.path, tab.name)}
                </button>
              ))}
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
              <p className="muted hint">Ctrl-click adds items. Shift-click selects the range. A red frame is an item with no price yet.</p>
            </div>
            {activeTab && (activeTab.kind === "folder" || activeTab.scanned === false) ? (
              <Unscanned tab={activeTab} scanning={state.scanning} />
            ) : bossPages.length && state.settings.view === "grid" ? (
              <BossBoard pages={bossPages} items={items} prices={state.prices} selected={state.selectedIds} onSelect={pick} onHover={showHover} />
            ) : state.settings.view === "grid" && activeTab ? (
              <Grid tab={activeTab} items={items} prices={state.prices} selected={state.selectedIds} onSelect={pick} onHover={showHover} />
            ) : (
              <Table items={items} state={state} onSelect={pick} onHover={showHover} />
            )}
          </section>
          <aside className="detail">
            {selected ? <Detail item={selected} state={state} strategy={strategy} setStrategy={setStrategy} /> : <p className="muted">Select an item to read its lines and price it.</p>}
            <Queue state={state} />
          </aside>
        </div>
      )}
      {hover && <ItemHover item={hover.item} x={hover.x} y={hover.y} price={hoverQuote ? formatQuote(hoverQuote) : null} />}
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
  if (tab.kind === "folder") {
    return (
      <div className="unscanned">
        <p>This is a folder. The pages inside it are listed under its name.</p>
      </div>
    );
  }
  return (
    <div className="unscanned">
      <p>Not scanned yet</p>
      <button className="primary" onClick={() => void api.scanNow()} disabled={scanning}>
        {scanning ? "Scanning" : "Scan now"}
      </button>
      <p className="muted">Reads every stash page already opened in this session. It does not switch tabs.</p>
    </div>
  );
}

function Worth({ title, summary }: { title: string; summary: ReturnType<typeof snapshotWorth> }) {
  return (
    <div className="worth">
      <h2>{title}</h2>
      <strong>{summary.priced ? `≈ ${summary.divine.toFixed(2)} divine` : "No prices yet"}</strong>
      <span>{summary.priced} priced · {summary.unpriced} unpriced · {summary.stale} stale{summary.complete ? "" : " · partial"}</span>
    </div>
  );
}

function irradiatedValue(item: ItemSnapshot): number | null {
  const line = [...item.implicits, ...item.lines].find((entry) => /irradiat/i.test(entry.text));
  const value = line?.values[0];
  return value != null && value < 1000 ? value : null;
}

function displayName(item: ItemSnapshot): string {
  if (item.icon === "tablet" && (item.name === "Generic Augment" || /irradiat/i.test(item.name) || irradiatedValue(item) != null)) {
    return "Irradiated Tablet";
  }
  return item.name;
}

const MOD_LABELS: Record<string, string> = {
  Irradiated: "Irradiated",
  TowerAddIrradiatedToMapsImplicit: "Irradiated",
  TowerMonsterEffectiveness1: "Monster effectiveness",
  TowerExperienceGainIncrease1: "Experience gain",
  TowerAdditionalStrongboxChance: "Strongbox chance",
  TowerStoneCircleChance: "Stone circle chance",
  TowerMagicPackIncrease1: "Magic packs",
  TowerAdditionalSpiritChance: "Spirit chance",
  TowerMapDroppedMapsIncrease: "Maps dropped",
  TowerAdditionalShrineChance: "Shrine chance",
  TowerRarePackIncrease1: "Rare packs",
  TowerDroppedGoldIncrease1: "Gold found",
  TowerAdditionalEssenceChance: "Essence chance",
  TowerMonsterRarityIncrease1: "Monster rarity",
  TowerDroppedItemRarityIncrease1: "Item rarity",
  TowerAdditionalShrine1: "Additional shrine",
  TowerAdditionalExileChance: "Exile chance",
};

const LINE_GROUPS: Array<{ id: LineGroup; label: string }> = [
  { id: "implicit", label: "Implicit" },
  { id: "prefix", label: "Prefix" },
  { id: "suffix", label: "Suffix" },
  { id: "explicit", label: "Explicit" },
  { id: "enchant", label: "Enchant" },
];

function lineGroup(line: ItemLine, fallback: LineGroup): LineGroup {
  return line.group ?? fallback;
}

function LineView({ line }: { line: ItemLine }) {
  return (
    <>
      {line.crafted ? <span className="tier">C</span> : line.tier ? <span className="tier">T{line.tier}</span> : null}
      {displayLine(line)}
    </>
  );
}

function LineGroups({ item }: { item: ItemSnapshot }) {
  const tagged = [
    ...item.implicits.map((line) => ({ ...line, group: lineGroup(line, "implicit") })),
    ...item.lines.map((line) => ({ ...line, group: lineGroup(line, "explicit") })),
  ];
  const groups = LINE_GROUPS.map((group) => ({ ...group, lines: tagged.filter((line) => line.group === group.id) })).filter((group) => group.lines.length);
  if (!groups.length) return <ul><li>No modifiers.</li></ul>;
  return (
    <div className="mod-groups">
      {groups.map((group) => (
        <section key={group.id} className={`mod-group ${group.id}`}>
          <h3>{group.label}</h3>
          <ul>
            {group.lines.map((line, index) => (
              <li key={`${group.id}-${index}`}><LineView line={line} /></li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function displayLine(line: { text: string; values: number[] }): string {
  const label = MOD_LABELS[line.text] ?? line.text;
  if (/\d/.test(label)) return label;
  const shown = line.values.filter((value) => Math.abs(value) < 1000);
  return shown.length ? `${label} ${shown.join(" / ")}` : label;
}

function ItemMark({ item }: { item: ItemSnapshot }) {
  const [failed, setFailed] = useState(false);
  const src = failed ? null : itemArt(displayName(item), item.baseType, item.rarity);
  if (!src) {
    if (item.icon === "tablet" && displayName(item) === "Irradiated Tablet") return <TabletGlyph value={irradiatedValue(item)} />;
    return (
      <>
        <i className={`icon ${item.icon}`} />
        <span>{item.stackSize > 1 ? item.stackSize : displayName(item)}</span>
      </>
    );
  }
  const badge = item.stackSize > 1 ? item.stackSize : item.icon === "tablet" ? irradiatedValue(item) : null;
  return (
    <span className="art">
      <img src={src} alt="" draggable={false} onError={() => setFailed(true)} />
      {badge != null && <b>{badge}</b>}
    </span>
  );
}

function ItemThumb({ item }: { item: ItemSnapshot }) {
  const src = itemArt(displayName(item), item.baseType, item.rarity);
  if (src) return <img className="thumb" src={src} alt="" />;
  if (item.icon === "tablet" && displayName(item) === "Irradiated Tablet") return <TabletGlyph value={irradiatedValue(item)} />;
  return null;
}

function TabletGlyph({ value }: { value: number | null }) {
  return (
    <span className="tablet-glyph" aria-hidden>
      <svg viewBox="0 0 32 32">
        <rect x="5" y="3" width="22" height="26" rx="3" fill="#2c3324" stroke="#d5e2a8" strokeWidth="1.4" />
        <rect x="8" y="6" width="16" height="15" rx="1.5" fill="#171c13" />
        <g fill="#d6e36a" transform="translate(16 13.5)">
          <circle r="2" />
          <path d="M0-3.1c1.7-2.4 4.2-2.2 3.6-.4-.5 1.5-2.2 1.3-3.6.4z" />
          <path d="M2.7 1.6c2.9.2 3.4 2.8 1.6 3.2-1.5.4-2.3-1.2-1.6-3.2z" />
          <path d="M-2.7 1.6c-2.9.2-3.4 2.8-1.6 3.2 1.5.4 2.3-1.2 1.6-3.2z" />
        </g>
      </svg>
      {value != null && <b>{value}</b>}
    </span>
  );
}

function BossBoard({
  pages,
  items,
  prices,
  selected,
  onSelect,
  onHover,
}: {
  pages: StashTab[];
  items: ItemSnapshot[];
  prices: Record<string, PriceQuote>;
  selected: string[];
  onSelect: ItemSelect;
  onHover: (item: ItemSnapshot | null, x?: number, y?: number) => void;
}) {
  const sections = ["Fragments", "Tablets", "Trials"].filter((section) => pages.some((tab) => tab.path[1] === section));
  const [section, setSection] = useState(sections.includes("Tablets") ? "Tablets" : sections[0] ?? "Tablets");
  const inSection = pages.filter((tab) => tab.path[1] === section);
  const [pageId, setPageId] = useState(inSection[0]?.id ?? "");
  const page = inSection.find((tab) => tab.id === pageId) ?? inSection[0] ?? null;
  return (
    <div className="special">
      <div className="sections">
        {sections.map((entry) => (
          <button key={entry} className={entry === section ? "on" : ""} onClick={() => setSection(entry)}>
            {entry}
          </button>
        ))}
      </div>
      {inSection.length > 1 && (
        <div className="pages">
          {inSection.map((tab) => (
            <button key={tab.id} className={tab.id === page?.id ? "on" : ""} onClick={() => setPageId(tab.id)}>
              {tab.name}
              <span>{items.filter((item) => item.tabId === tab.id).length}</span>
            </button>
          ))}
        </div>
      )}
      {page && <Grid tab={page} items={items} prices={prices} selected={selected} onSelect={onSelect} onHover={onHover} />}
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
}: {
  tab: StashTab;
  items: ItemSnapshot[];
  prices: Record<string, PriceQuote>;
  selected: string[];
  onSelect: ItemSelect;
  onHover: (item: ItemSnapshot | null, x?: number, y?: number) => void;
}) {
  const size = 34;
  const placed = items.filter((item) => item.tabId === tab.id).sort((a, b) => a.y - b.y || a.x - b.x);
  const order = placed.map((item) => item.instanceId);
  useEffect(() => () => onHover(null), [onHover, tab.id]);
  return (
    <div className="board" style={{ width: tab.cols * size, height: Math.min(tab.rows, 12) * size }} onMouseLeave={() => onHover(null)}>
      {placed.map((item) => (
        <button
          key={item.instanceId}
          className={`cell rarity-${item.rarity.toLowerCase()} ${prices[item.priceKey] ? "" : "unpriced"} ${selected.includes(item.instanceId) ? "selected" : ""}`}
          style={{ left: item.x * size, top: item.y * size, width: item.w * size - 4, height: item.h * size - 4 }}
          title={prices[item.priceKey] ? undefined : "Not price checked"}
          onClick={(event) => onSelect(item.instanceId, event, order)}
          onMouseEnter={(event) => onHover(item, event.clientX, event.clientY)}
          onMouseMove={(event) => onHover(item, event.clientX, event.clientY)}
        >
          <ItemMark item={item} />
        </button>
      ))}
    </div>
  );
}

function ItemHover({ item, x, y, price }: { item: ItemSnapshot; x: number; y: number; price: string | null }) {
  const width = 320;
  const left = Math.max(8, Math.min(x + 16, window.innerWidth - width - 8));
  const top = y > window.innerHeight - 220 ? Math.max(8, y - 220) : Math.min(y + 16, window.innerHeight - 48);
  const base = displayName(item) === item.baseType || item.baseType === "Generic Augment" ? null : item.baseType;
  return (
    <aside className="hover-card" style={{ left, top, width }}>
      <p className={`rarity-${item.rarity.toLowerCase()}`}>{item.rarity}</p>
      <h2><ItemThumb item={item} />{displayName(item)}</h2>
      <p className="muted">
        {base ? `${base} · ` : ""}ilvl {item.ilvl || "—"}
        {item.corrupted ? " · corrupted" : ""}
        {item.stackSize > 1 ? ` · stack ${item.stackSize}` : ""}
      </p>
      <LineGroups item={item} />
      {price && <p className="price">{price}</p>}
    </aside>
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
              className={`${quote ? "" : "unpriced"} ${state.selectedIds.includes(item.instanceId) ? "selected" : ""} ${stale ? "stale" : ""}`}
              onClick={(event) => onSelect(item.instanceId, event, order)}
              onMouseEnter={(event) => onHover(item, event.clientX, event.clientY)}
              onMouseMove={(event) => onHover(item, event.clientX, event.clientY)}
              onMouseLeave={() => onHover(null)}
            >
              <td>{tabLabel(item.tabPath, item.tabName)}</td>
              <td className="item-name"><ItemThumb item={item} />{displayName(item)}</td>
              <td className={`rarity-${item.rarity.toLowerCase()}`}>{item.rarity}</td>
              <td>{item.ilvl || "—"}</td>
              <td>{item.lines.length}</td>
              <td>{quote ? formatQuote(quote) : "Unpriced"}</td>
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
      <p className="price">{quote ? formatQuote(quote) : "Not priced"}</p>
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
      <p className="muted">Keyring: {state.keyringAvailable == null ? "checking" : state.keyringAvailable ? "available" : "unavailable, session stays in memory only"}.</p>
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

function filteredItems(state: AppState, tabId: string | null, query: string, rarity: string, priced: string, minPrice: string, pageIds: string[] = []): ItemSnapshot[] {
  const needle = query.trim().toLowerCase();
  const minimum = Number(minPrice);
  const pages = new Set(pageIds);
  return (state.snapshot?.items ?? []).filter((item) => {
    if (tabId && item.tabId !== tabId && !pages.has(item.tabId)) return false;
    if (rarity !== "any" && item.rarity.toLowerCase() !== rarity.toLowerCase()) return false;
    const quote = state.prices[item.priceKey];
    const stale = quote ? Date.now() - Date.parse(quote.pricedAt) > state.settings.staleAfterHours * 3600_000 : false;
    if (priced === "priced" && !quote) return false;
    if (priced === "unpriced" && quote) return false;
    if (priced === "stale" && !stale) return false;
    if (minPrice && (!quote || (quote.chaos ?? 0) < minimum)) return false;
    if (!needle) return true;
    const haystack = [item.name, item.baseType, item.itemClass, ...item.lines.map((line) => line.text), ...item.implicits.map((line) => line.text)].join(" ").toLowerCase();
    return haystack.includes(needle);
  });
}
