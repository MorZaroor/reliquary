import { useEffect, useRef, useState } from "react";
import { bridge } from "./bridge-client";
import { comparePriceDesc, formatAmount, formatQuote } from "../core/format";
import { isInventoryCurrency, quoteForItem } from "../core/inventory";
import type { AppState, ItemSnapshot, PriceQuote, StashSnapshot } from "../core/types";
import { displayName, ItemHover, ItemMark, ItemStats, ItemThumb } from "./itemCard";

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
  const scanBaseline = useRef<StashSnapshot | null>(null);
  const status = inventoryStatus(state, scanning);
  const picked = findSelected(state, selected);
  const hoverQuote = hover ? priceText(hover.item, quoteForItem(hover.item, state.prices)) : null;

  useEffect(() => {
    if (!scanning) return;
    if (state.inventory.snapshot !== scanBaseline.current) setScanning(false);
    else if (state.inventory.message && !state.inventory.message.startsWith("Auto watch is idle")) setScanning(false);
  }, [scanning, state.inventory.snapshot, state.inventory.message]);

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
              Auto watch while mapping (when detected). Only identified items are auto-priced. Currency stacks are shown only.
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
            <span className={status.kind === "error" ? "queue error" : "muted"}>{status.text}</span>
          </div>
          {state.inventory.message && (
            <p className={state.inventory.message.startsWith("Auto watch is idle") ? "muted" : "queue error"}>
              {state.inventory.message}
            </p>
          )}
          <div className="inventory-stage">
            <div
              className={`inventory-grid${scanning ? " scanning" : ""}`}
              style={{ gridTemplateColumns: `repeat(${COLS}, ${CELL}px)`, gridTemplateRows: `repeat(${ROWS}, ${CELL}px)` }}
              onMouseLeave={() => setHover(null)}
            >
              {Array.from({ length: COLS * ROWS }, (_, index) => {
                const x = index % COLS;
                const y = Math.floor(index / COLS);
                if (occupied.has(`${x},${y}`)) return null;
                return <div key={`${x}-${y}`} className="inventory-cell" style={{ gridColumn: x + 1, gridRow: y + 1 }} />;
              })}
              {items.map((item) => (
                <InventoryItem
                  key={item.instanceId}
                  item={item}
                  threshold={threshold}
                  prices={state.prices}
                  selected={selected?.source === "bag" && selected.id === item.instanceId}
                  onSelect={() => toggleSelect(setSelected, { source: "bag", id: item.instanceId, index: 0 })}
                  onHover={(x, y) => setHover({ item, x, y })}
                />
              ))}
            </div>
            <ItemList
              items={items}
              prices={state.prices}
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
                      <span className="muted">{priceText(item, quoteForItem(item, state.prices))}</span>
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
              <ItemStats item={picked} price={priceText(picked, quoteForItem(picked, state.prices))} />
              <button type="button" className="trade-search" onClick={() => void openTradeSearch(picked, setTradeError)}>
                Trade search
              </button>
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

function priceText(item: ItemSnapshot, quote: PriceQuote | undefined): string {
  if (isInventoryCurrency(item)) return "Currency";
  if (!item.identified) return "ID first";
  if (!quote) return "Unpriced";
  const text = formatQuote(quote);
  if (quote.linesSkipped.length > 0) return `${text} · not an exact match (${quote.linesSkipped.length} mods skipped)`;
  return text;
}

function InventoryItem({
  item,
  threshold,
  prices,
  selected,
  onSelect,
  onHover,
}: {
  item: ItemSnapshot;
  threshold: number;
  prices: AppState["prices"];
  selected: boolean;
  onSelect: () => void;
  onHover: (x: number, y: number) => void;
}) {
  const quote = quoteForItem(item, prices);
  const listed = exactQuote(quote);
  const currency = isInventoryCurrency(item);
  const skipPrice = currency || !item.identified;
  const junk = listed?.chaos != null && threshold > 0 && listed.chaos < threshold;
  const w = Math.max(1, item.w);
  const h = Math.max(1, item.h);
  return (
    <button
      type="button"
      className={`inventory-item rarity-${item.rarity.toLowerCase()}${skipPrice ? " not-priced" : ""}${junk ? " drop-junk" : ""}${selected ? " selected" : ""}`}
      style={{ gridColumn: `${item.x + 1} / span ${w}`, gridRow: `${item.y + 1} / span ${h}` }}
      onClick={(event) => {
        event.stopPropagation();
        onSelect();
      }}
      onMouseEnter={(event) => onHover(event.clientX, event.clientY)}
      onMouseMove={(event) => onHover(event.clientX, event.clientY)}
    >
      <ItemMark item={item} />
      {!item.identified ? <span className="inv-tag">ID first</span> : null}
      {listed ? (
        <span className="inv-price">
          <strong>{formatAmount(listed.amount)}</strong>
          <small>{listed.currency}</small>
        </span>
      ) : item.identified && !currency ? <span className="inv-tag">Unpriced</span> : null}
    </button>
  );
}

function ItemList({
  items,
  prices,
  selectedId,
  onSelect,
}: {
  items: ItemSnapshot[];
  prices: AppState["prices"];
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
                <span className={exactQuote(quote) ? "inv-list-price" : "muted"}>{listPrice(item, quote)}</span>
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

function listPrice(item: ItemSnapshot, quote: PriceQuote | undefined): string {
  if (isInventoryCurrency(item)) return item.stackSize > 1 ? `×${item.stackSize}` : "";
  if (!item.identified) return "ID first";
  const listed = exactQuote(quote);
  if (!listed) return "Unpriced";
  return `${formatAmount(listed.amount)} ${listed.currency}`;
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
  return ` · ${priceText(item, quote)}`;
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
  if (state.inventory.stashUiOpen && !state.inventory.forcePending) {
    return { kind: "ok", text: "Paused — stash or vendor open" };
  }
  if (state.settings.inventoryWatch === "auto_map" && state.inventory.inMap === false && !state.inventory.forcePending) {
    return { kind: "ok", text: "Paused — not in a map" };
  }
  if (state.inventory.watching) return { kind: "ok", text: "Watching" };
  return { kind: "ok", text: "Idle" };
}
