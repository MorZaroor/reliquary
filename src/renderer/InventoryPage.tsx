import { useEffect, useRef, useState } from "react";
import { bridge } from "./bridge-client";
import { comparePriceDesc, displayQuoteAmount, formatAmount, formatDisplayQuote } from "../core/format";
import { inventoryCellKey, isInventoryCurrency, itemIsIgnored, quoteForItem } from "../core/inventory";
import type { AppState, ItemSnapshot, PriceQuote, StashSnapshot } from "../core/types";
import { displayName, ItemHover, ItemMark, ItemStats, ItemThumb, type PriceDisplay } from "./itemCard";

const api = bridge();

const COLS = 12;
const ROWS = 5;
const CELL = 52;

type Selection = { source: "bag" | "history"; id: string; index: number };

export function InventoryPage({ state }: { state: AppState }) {
  const snapshot = state.inventory.snapshot;
  const items = snapshot?.items ?? [];
  const threshold = state.settings.inventoryDropThreshold;
  const watching = state.settings.inventoryWatch !== "off";
  const [scanning, setScanning] = useState(false);
  const [tradeError, setTradeError] = useState<string | null>(null);
  const [hover, setHover] = useState<{ item: ItemSnapshot; x: number; y: number } | null>(null);
  const [selected, setSelected] = useState<Selection | null>(null);
  const [editing, setEditing] = useState(false);
  const [draftIgnored, setDraftIgnored] = useState<string[] | null>(null);
  const drag = useRef<{ startX: number; startY: number; ignore: boolean } | null>(null);
  const ignored = draftIgnored ?? state.settings.inventoryIgnoredCells ?? [];
  const ignoredSet = new Set(ignored);
  const draftRef = useRef(draftIgnored);
  const editingRef = useRef(editing);
  draftRef.current = draftIgnored;
  editingRef.current = editing;
  const scanBaseline = useRef<StashSnapshot | null>(null);
  const status = inventoryStatus(state, scanning);
  const picked = findSelected(state, selected);
  const priceDisplay: PriceDisplay = {
    currency: state.settings.priceCurrency ?? "divine",
    rates: state.currencyRates ?? { exaltedPerDivine: null, chaosPerDivine: null },
  };
  const hoverQuote = hover ? priceText(hover.item, quoteForItem(hover.item, state.prices), itemIsIgnored(hover.item, ignoredSet), priceDisplay) : null;

  useEffect(() => {
    if (!scanning) return;
    if (state.inventory.snapshot !== scanBaseline.current) setScanning(false);
    else if (state.inventory.message && !state.inventory.message.startsWith("Auto watch is idle")) setScanning(false);
  }, [scanning, state.inventory.snapshot, state.inventory.message]);

  useEffect(() => {
    if (!editing) return;
    const stop = () => {
      drag.current = null;
    };
    window.addEventListener("mouseup", stop);
    return () => window.removeEventListener("mouseup", stop);
  }, [editing]);

  useEffect(() => () => {
    if (editingRef.current) void api.updateSettings({ inventoryIgnoredCells: draftRef.current ?? [] });
  }, []);

  async function setThreshold(value: number) {
    await api.updateSettings({ inventoryDropThreshold: Math.max(0, value) });
  }

  function setWatch(on: boolean) {
    void api.updateSettings({ inventoryWatch: on ? "auto_map" : "off" });
  }

  function forceCheck() {
    scanBaseline.current = state.inventory.snapshot;
    setScanning(true);
    setHover(null);
    void api.forceInventoryCheck().catch(() => setScanning(false));
  }

  function priceBag(mode: "all" | "unpriced") {
    void api.priceInventory(mode);
  }

  async function toggleEdit() {
    if (!editing) {
      setDraftIgnored([...(state.settings.inventoryIgnoredCells ?? [])]);
      setEditing(true);
      setSelected(null);
      return;
    }
    await api.updateSettings({ inventoryIgnoredCells: draftIgnored ?? [] });
    setDraftIgnored(null);
    setEditing(false);
  }

  function paintCells(x0: number, y0: number, x1: number, y1: number, ignore: boolean) {
    const left = Math.min(x0, x1);
    const right = Math.max(x0, x1);
    const top = Math.min(y0, y1);
    const bottom = Math.max(y0, y1);
    setDraftIgnored((current) => {
      const next = new Set(current ?? ignored);
      for (let y = top; y <= bottom; y += 1) {
        for (let x = left; x <= right; x += 1) {
          const key = inventoryCellKey(x, y);
          if (ignore) next.add(key);
          else next.delete(key);
        }
      }
      return [...next];
    });
  }

  const occupied = new Set<string>();
  for (const item of items) {
    for (let dy = 0; dy < Math.max(1, item.h); dy += 1) {
      for (let dx = 0; dx < Math.max(1, item.w); dx += 1) occupied.add(`${item.x + dx},${item.y + dy}`);
    }
  }

  return (
    <section className="inventory-page">
      <div className="inventory-layout">
        <div
          className="inventory-main"
          onClick={(event) => {
            const target = event.target as HTMLElement;
            if (target.closest("button, input, select, a")) return;
            setSelected(null);
          }}
        >
          <header>
            <h2>Inventory</h2>
            <p className="muted">
              Auto watch reloads the bag when it changes. Only identified items are auto-priced. Currency stacks are shown only.
            </p>
          </header>
          <div className="inventory-bar">
            <span className="watch-switch">
              <span className="muted">Auto watch</span>
              <button type="button" aria-pressed={!watching} className={watching ? "" : "on"} onClick={() => setWatch(false)}>
                Off
              </button>
              <button type="button" aria-pressed={watching} className={watching ? "on" : ""} onClick={() => setWatch(true)}>
                On
              </button>
            </span>
            <label>
              Drop below
              <input
                type="number"
                min={0}
                step={1}
                value={threshold}
                onChange={(event) => void setThreshold(Number(event.target.value))}
              />
            </label>
            <span className="muted">Uses the lowest exact trade listing on the item.</span>
            <button type="button" className="primary" disabled={scanning} onClick={forceCheck}>
              {scanning ? "Scanning…" : "Force check"}
            </button>
            <button type="button" disabled={scanning || editing} onClick={() => priceBag("all")}>Price all</button>
            <button type="button" disabled={scanning || editing} onClick={() => priceBag("unpriced")}>Price unpriced</button>
            <button type="button" className={editing ? "on" : ""} aria-pressed={editing} onClick={() => void toggleEdit()}>
              Edit mode
            </button>
            <span className={status.kind === "error" ? "queue error" : "muted"}>{status.text}</span>
          </div>
          {state.inventory.message && (
            <p className={state.inventory.message.startsWith("Auto watch is idle") ? "muted" : "queue error"}>
              {state.inventory.message}
            </p>
          )}
          <div className="inventory-stage">
            <div
              className={`inventory-grid${scanning ? " scanning" : ""}${editing ? " editing" : ""}`}
              style={{ gridTemplateColumns: `repeat(${COLS}, ${CELL}px)`, gridTemplateRows: `repeat(${ROWS}, ${CELL}px)` }}
              onMouseLeave={() => {
                setHover(null);
              }}
            >
              {Array.from({ length: COLS * ROWS }, (_, index) => {
                const x = index % COLS;
                const y = Math.floor(index / COLS);
                const ignoredCell = ignoredSet.has(inventoryCellKey(x, y));
                if (occupied.has(`${x},${y}`) && !editing) return null;
                return (
                  <div
                    key={`${x}-${y}`}
                    className={`inventory-cell${ignoredCell ? " ignored" : ""}`}
                    style={{ gridColumn: x + 1, gridRow: y + 1 }}
                    onMouseDown={(event) => {
                      if (!editing) return;
                      event.preventDefault();
                      const ignore = !ignoredSet.has(inventoryCellKey(x, y));
                      drag.current = { startX: x, startY: y, ignore };
                      paintCells(x, y, x, y, ignore);
                    }}
                    onMouseEnter={() => {
                      if (!editing || !drag.current) return;
                      paintCells(drag.current.startX, drag.current.startY, x, y, drag.current.ignore);
                    }}
                  />
                );
              })}
              {items.map((item) => (
                <InventoryItem
                  key={item.instanceId}
                  item={item}
                  threshold={threshold}
                  prices={state.prices}
                  display={priceDisplay}
                  ignored={itemIsIgnored(item, ignoredSet)}
                  editing={editing}
                  selected={selected?.source === "bag" && selected.id === item.instanceId}
                  onSelect={() => toggleSelect(setSelected, { source: "bag", id: item.instanceId, index: 0 })}
                  onHover={(x, y) => setHover({ item, x, y })}
                />
              ))}
            </div>
            <ItemList
              items={items}
              prices={state.prices}
              display={priceDisplay}
              selectedId={selected?.source === "bag" ? selected.id : null}
              onSelect={(item) => toggleSelect(setSelected, { source: "bag", id: item.instanceId, index: 0 })}
            />
          </div>
          {!watching && !items.length && (
            <p className="muted">Inventory watch is off. Turn Auto watch on, or use Force check.</p>
          )}
          {state.inventory.removedHistory.length > 0 && (
            <section className="inventory-history">
              <h3>Left the bag</h3>
              <ul>
                {state.inventory.removedHistory.map((item, index) => (
                  <li key={`${item.instanceId}-${index}`}>
                    <button
                      type="button"
                      className={`${selected?.source === "history" && selected.index === index ? "selected" : ""}${isInventoryCurrency(item) || !item.identified ? " not-priced" : ""}`}
                      onClick={() => toggleSelect(setSelected, { source: "history", id: item.instanceId, index })}
                      onMouseEnter={(event) => setHover({ item, x: event.clientX, y: event.clientY })}
                      onMouseMove={(event) => setHover({ item, x: event.clientX, y: event.clientY })}
                      onMouseLeave={() => setHover(null)}
                    >
                      <span className="history-name"><ItemThumb item={item} />{itemLabel(item)}</span>
                      <span className="muted">{priceText(item, quoteForItem(item, state.prices), false, priceDisplay)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        <aside className="inventory-side">
          {picked && (
            <div className="inventory-stats">
              <ItemStats item={picked} price={priceText(picked, quoteForItem(picked, state.prices), itemIsIgnored(picked, ignoredSet), priceDisplay)} />
              <div className="inventory-item-actions">
                <button type="button" className="trade-search" onClick={() => void openTradeSearch(picked, setTradeError)}>
                  Trade search
                </button>
                <button type="button" onClick={() => void api.priceInventoryItem(picked.instanceId)}>
                  Price check
                </button>
              </div>
              {tradeError && <p className="queue error">{tradeError}</p>}
            </div>
          )}
          <PriceChecks state={state} />
        </aside>
      </div>
      {hover && <ItemHover item={hover.item} x={hover.x} y={hover.y} price={hoverQuote} />}
    </section>
  );
}

async function openTradeSearch(item: ItemSnapshot, setTradeError: (value: string | null) => void) {
  setTradeError(null);
  try {
    await api.openItemTrade(item);
  } catch (error) {
    setTradeError(error instanceof Error ? error.message : "Could not open the trade search.");
  }
}

function toggleSelect(setSelected: (value: Selection | null | ((current: Selection | null) => Selection | null)) => void, next: Selection) {
  setSelected((current) =>
    current && current.source === next.source && current.id === next.id && current.index === next.index ? null : next,
  );
}

function findSelected(state: AppState, selected: Selection | null): ItemSnapshot | null {
  if (!selected) return null;
  if (selected.source === "history") return state.inventory.removedHistory[selected.index] ?? null;
  return state.inventory.snapshot?.items.find((item) => item.instanceId === selected.id) ?? null;
}

function itemLabel(item: ItemSnapshot): string {
  return item.identified ? displayName(item) : `Unidentified ${item.baseType || item.name}`;
}

function exactQuote(quote: PriceQuote | undefined): PriceQuote | undefined {
  if (!quote || quote.linesSkipped.length > 0) return undefined;
  return quote;
}

function priceText(item: ItemSnapshot, quote: PriceQuote | undefined, ignored = false, display?: PriceDisplay): string {
  if (isInventoryCurrency(item)) return "Currency";
  if (!item.identified) return "ID first";
  if (ignored) return "Ignored";
  if (!quote) return "Unpriced";
  const text = display ? formatDisplayQuote(quote, display.currency, display.rates) : formatDisplayQuote(quote);
  if (quote.linesSkipped.length > 0) return `${text} · not an exact match (${quote.linesSkipped.length} mods skipped)`;
  return text;
}

function InventoryItem({
  item,
  threshold,
  prices,
  display,
  selected,
  ignored,
  editing,
  onSelect,
  onHover,
}: {
  item: ItemSnapshot;
  threshold: number;
  prices: AppState["prices"];
  display: PriceDisplay;
  selected: boolean;
  ignored: boolean;
  editing: boolean;
  onSelect: () => void;
  onHover: (x: number, y: number) => void;
}) {
  const quote = quoteForItem(item, prices);
  const listed = exactQuote(quote);
  const shown = listed ? displayQuoteAmount(listed, display.currency, display.rates) : null;
  const currency = isInventoryCurrency(item);
  const skipPrice = currency || !item.identified;
  const junk = listed?.chaos != null && threshold > 0 && listed.chaos < threshold;
  const w = Math.max(1, item.w);
  const h = Math.max(1, item.h);
  return (
    <button
      type="button"
      className={`inventory-item rarity-${item.rarity.toLowerCase()}${skipPrice ? " not-priced" : ""}${junk ? " drop-junk" : ""}${selected ? " selected" : ""}${ignored ? " ignored" : ""}${editing ? " editing" : ""}`}
      style={{ gridColumn: `${item.x + 1} / span ${w}`, gridRow: `${item.y + 1} / span ${h}` }}
      onClick={(event) => {
        event.stopPropagation();
        if (editing) return;
        onSelect();
      }}
      onMouseEnter={(event) => onHover(event.clientX, event.clientY)}
      onMouseMove={(event) => onHover(event.clientX, event.clientY)}
    >
      <ItemMark item={item} />
      {!item.identified ? <span className="inv-tag">ID first</span> : null}
      {listed ? (
        <span className="inv-price">
          <strong>{formatAmount(shown?.amount ?? listed.amount)}</strong>
          <small>{shown?.currency ?? listed.currency}</small>
        </span>
      ) : ignored && item.identified && !currency ? <span className="inv-tag">Ignored</span> : item.identified && !currency ? <span className="inv-tag">Unpriced</span> : null}
    </button>
  );
}

function ItemList({
  items,
  prices,
  display,
  selectedId,
  onSelect,
}: {
  items: ItemSnapshot[];
  prices: AppState["prices"];
  display: PriceDisplay;
  selectedId: string | null;
  onSelect: (item: ItemSnapshot) => void;
}) {
  const ranked = [...items].sort((left, right) => {
    const group = listGroup(left, prices) - listGroup(right, prices);
    if (group) return group;
    const byPrice = comparePriceDesc(exactQuote(quoteForItem(left, prices)), exactQuote(quoteForItem(right, prices)));
    if (byPrice) return byPrice;
    return displayName(left).localeCompare(displayName(right));
  });
  return (
    <section className="inventory-list">
      <h3>By price</h3>
      {!ranked.length && <p className="muted">The bag is empty.</p>}
      <ul>
        {ranked.map((item) => {
          const quote = quoteForItem(item, prices);
          const skipPrice = isInventoryCurrency(item) || !item.identified;
          return (
            <li key={item.instanceId}>
              <button
                type="button"
                className={`${selectedId === item.instanceId ? "selected" : ""}${skipPrice ? " not-priced" : ""}`}
                onClick={() => onSelect(item)}
              >
                <span className="history-name"><ItemThumb item={item} />{itemLabel(item)}</span>
                <span className={exactQuote(quote) ? "inv-list-price" : "muted"}>{listPrice(item, quote, display)}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function listGroup(item: ItemSnapshot, prices: AppState["prices"]): number {
  if (isInventoryCurrency(item) || !item.identified) return 2;
  return exactQuote(quoteForItem(item, prices)) ? 0 : 1;
}

function listPrice(item: ItemSnapshot, quote: PriceQuote | undefined, display: PriceDisplay): string {
  if (isInventoryCurrency(item)) return item.stackSize > 1 ? `×${item.stackSize}` : "";
  if (!item.identified) return "ID first";
  const listed = exactQuote(quote);
  if (!listed) return "Unpriced";
  const shown = displayQuoteAmount(listed, display.currency, display.rates);
  return `${formatAmount(shown.amount)} ${shown.currency}`;
}

function PriceChecks({ state }: { state: AppState }) {
  const jobs = state.queue.filter((job) => job.lane === "inventory" || job.status === "waiting" || job.status === "running");
  const active = jobs.some((job) => job.status === "waiting" || job.status === "running");
  return (
    <div className="queue">
      <header>
        <h2>Price checks</h2>
        {active && <button type="button" onClick={() => void api.cancelQueue()}>Stop</button>}
      </header>
      {!jobs.length && <p className="muted">No price checks yet.</p>}
      {jobs.map((job) => (
        <p key={job.id} className={job.status}>
          {job.name} · {jobLabel(job.status)}
          {job.lane === "stash" ? " · stash" : ""}
          {jobOutcome(state, job)}
          {job.error ? ` · ${job.error}` : ""}
        </p>
      ))}
    </div>
  );
}

function jobOutcome(state: AppState, job: AppState["queue"][number]): string {
  if (job.status !== "done") return "";
  const item =
    state.inventory.snapshot?.items.find((entry) => entry.instanceId === job.instanceId)
    ?? state.inventory.removedHistory.find((entry) => entry.instanceId === job.instanceId)
    ?? state.snapshot?.items.find((entry) => entry.instanceId === job.instanceId);
  if (!item) return "";
  const quote = quoteForItem(item, state.prices);
  if (!quote) return "";
  return ` · ${priceText(item, quote, false, {
    currency: state.settings.priceCurrency ?? "divine",
    rates: state.currencyRates ?? { exaltedPerDivine: null, chaosPerDivine: null },
  })}`;
}

function jobLabel(status: AppState["queue"][number]["status"]): string {
  if (status === "running") return "checking";
  if (status === "waiting") return "waiting";
  if (status === "done") return "done";
  if (status === "stopped") return "stopped";
  return "failed";
}

function inventoryStatus(state: AppState, scanning: boolean): { kind: "ok" | "error"; text: string } {
  if (scanning) return { kind: "ok", text: "Scanning the bag…" };
  if (state.mode === "fixture" || state.sample) return { kind: "ok", text: "Use the live scanner for inventory reads." };
  if (state.settings.inventoryWatch === "off" && !state.inventory.forcePending) {
    return { kind: "ok", text: "Watch off" };
  }
  if (state.inventory.watching) return { kind: "ok", text: "Watching" };
  return { kind: "ok", text: "Idle" };
}
