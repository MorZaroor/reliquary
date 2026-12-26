import { useEffect, useMemo, useState } from "react";
import type { ItemSnapshot, PriceQuote, StashTab } from "../core/types";
import { StashCell } from "./itemCard";
import { fitCell, useStageBox } from "./stageBox";

type PickEvent = { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean };

type FragmentSlot = { name: string; x: number; y: number; w: number; h: number };

const CELL = 78;

const FRAGMENT_SLOTS: FragmentSlot[] = [
  { name: "Ancient Crisis Fragment", x: 339, y: 151, w: 1, h: 1 },
  { name: "Weathered Crisis Fragment", x: 429, y: 151, w: 1, h: 1 },
  { name: "Faded Crisis Fragment", x: 519, y: 151, w: 1, h: 1 },
  { name: "Shattered Triskelion", x: 668, y: 201, w: 2, h: 2 },
  { name: "Breach Splinter", x: 101, y: 281, w: 1, h: 1 },
  { name: "Breachstone", x: 201, y: 281, w: 1, h: 1 },
  { name: "Origin Spark", x: 429, y: 281, w: 1, h: 1 },
  { name: "Breachlord Sac", x: 112, y: 381, w: 2, h: 2 },
  { name: "Origin Cradle", x: 390, y: 381, w: 2, h: 2 },
  { name: "The Triskelion Reforged", x: 668, y: 381, w: 2, h: 2 },
  { name: "An Audience with the King", x: 60, y: 609, w: 1, h: 1 },
  { name: "Head of the King", x: 160, y: 609, w: 2, h: 1 },
  { name: "Call of the Shadows", x: 338, y: 609, w: 1, h: 1 },
  { name: "Simulacrum Splinter", x: 468, y: 609, w: 1, h: 1 },
  { name: "Simulacrum", x: 568, y: 609, w: 1, h: 1 },
  { name: "Raven's Reflection", x: 668, y: 609, w: 1, h: 1 },
  { name: "Kulemak's Invitation", x: 798, y: 609, w: 1, h: 1 },
  { name: "Deadly Fate", x: 339, y: 759, w: 1, h: 1 },
  { name: "Cowardly Fate", x: 429, y: 759, w: 1, h: 1 },
  { name: "Victorious Fate", x: 519, y: 759, w: 1, h: 1 },
  { name: "Petition Splinter", x: 10, y: 848, w: 1, h: 1 },
  { name: "Runic Splinter", x: 110, y: 848, w: 1, h: 1 },
];

const TABLET_TYPES = [
  { id: "Irradiated", label: "Irradiated" },
  { id: "Ritual", label: "Ritual" },
  { id: "Expedition", label: "Expedition" },
  { id: "Delirium", label: "Delirium" },
  { id: "Breach", label: "Breach" },
  { id: "Abyss", label: "Abyss" },
  { id: "Incursion", label: "Temple" },
  { id: "Boss", label: "Overseer" },
  { id: "Unique", label: "Unique" },
] as const;

const TRIAL_TYPES = [
  { id: "Sekhemas", label: "Djinn Baryas" },
  { id: "Chaos", label: "Inscribed Ultimatums" },
] as const;

function itemNames(item: ItemSnapshot): string[] {
  return [item.baseType, item.name].map((name) => name.trim().toLowerCase()).filter(Boolean);
}

function pageType(name: string): { type: string; page: number } {
  const match = name.trim().match(/^(.*?)(?:\s+(\d+))?$/);
  const type = (match?.[1] ?? name).trim();
  const page = match?.[2] ? Number(match[2]) : 1;
  return { type, page: Number.isFinite(page) && page > 0 ? page : 1 };
}

function sectionOf(tab: StashTab): string {
  return tab.path[1] ?? "";
}

export function FragmentBoard({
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
  onSelect: (id: string, event: PickEvent, order: string[]) => void;
  onHover: (item: ItemSnapshot | null, x?: number, y?: number) => void;
}) {
  const [section, setSection] = useState<"Fragments" | "Tablets" | "Trials">("Fragments");
  const [tabletType, setTabletType] = useState<(typeof TABLET_TYPES)[number]["id"]>("Irradiated");
  const [trialType, setTrialType] = useState<(typeof TRIAL_TYPES)[number]["id"]>("Sekhemas");
  const [pageNo, setPageNo] = useState(1);

  const fragmentItems = items.filter((item) => pages.some((tab) => tab.id === item.tabId && sectionOf(tab) === "Fragments"));
  const typedPages = useMemo(() => {
    const want = section === "Trials" ? trialType : tabletType;
    return pages
      .filter((tab) => sectionOf(tab) === section)
      .map((tab) => ({ tab, ...pageType(tab.name) }))
      .filter((entry) => entry.type === want || (section === "Tablets" && entry.type === "Mixed"))
      .sort((a, b) => a.page - b.page);
  }, [pages, section, tabletType, trialType]);
  const active = typedPages.find((entry) => entry.page === pageNo) ?? typedPages[0] ?? null;

  useEffect(() => {
    setPageNo(1);
  }, [section, tabletType, trialType]);

  return (
    <div className="special board-fill fragment-board">
      <div className="sections">
        {(["Fragments", "Tablets", "Trials"] as const).map((entry) => (
          <button key={entry} className={entry === section ? "on" : ""} onClick={() => setSection(entry)}>
            {entry}
          </button>
        ))}
      </div>
      {pages.length === 0 && (
        <p className="muted fragment-empty">Open Fragments, Tablets, or Trials in that stash, then scan. Each page you have opened this session is read.</p>
      )}
      {section === "Fragments" ? (
        <FragmentSlots items={fragmentItems} prices={prices} selected={selected} onSelect={onSelect} onHover={onHover} />
      ) : (
        <>
          <div className="pages fragment-types">
            {(section === "Tablets" ? TABLET_TYPES : TRIAL_TYPES).map((entry) => {
              const count = pages
                .filter((tab) => sectionOf(tab) === section && pageType(tab.name).type === entry.id)
                .reduce((sum, tab) => sum + items.filter((item) => item.tabId === tab.id).length, 0);
              const on = section === "Tablets" ? tabletType === entry.id : trialType === entry.id;
              return (
                <button
                  key={entry.id}
                  className={on ? "on" : ""}
                  onClick={() => {
                    if (section === "Tablets") setTabletType(entry.id as (typeof TABLET_TYPES)[number]["id"]);
                    else setTrialType(entry.id as (typeof TRIAL_TYPES)[number]["id"]);
                  }}
                >
                  {entry.label}
                  <span>{count}</span>
                </button>
              );
            })}
          </div>
          <div className="pages">
            {[1, 2, 3, 4, 5, 6].map((n) => {
              const entry = typedPages.find((page) => page.page === n);
              return (
                <button key={n} className={n === (active?.page ?? pageNo) ? "on" : ""} disabled={!entry} onClick={() => setPageNo(n)}>
                  {n}
                </button>
              );
            })}
          </div>
          {active ? (
            <TabletGrid tab={active.tab} items={items} prices={prices} selected={selected} onSelect={onSelect} onHover={onHover} />
          ) : (
            <p className="muted fragment-empty">Open this page in the fragment stash, then scan. Pages already opened this session are read.</p>
          )}
        </>
      )}
    </div>
  );
}

function FragmentSlots({
  items,
  prices,
  selected,
  onSelect,
  onHover,
}: {
  items: ItemSnapshot[];
  prices: Record<string, PriceQuote>;
  selected: string[];
  onSelect: (id: string, event: PickEvent, order: string[]) => void;
  onHover: (item: ItemSnapshot | null, x?: number, y?: number) => void;
}) {
  const byName = new Map<string, ItemSnapshot>();
  const unplaced: ItemSnapshot[] = [];
  for (const item of items) {
    const slot = FRAGMENT_SLOTS.find((entry) => itemNames(item).includes(entry.name.toLowerCase()));
    if (!slot || byName.has(slot.name)) {
      unplaced.push(item);
      continue;
    }
    byName.set(slot.name, item);
  }
  const order = [...byName.values(), ...unplaced].map((item) => item.instanceId);
  const { ref, box } = useStageBox();
  const naturalWidth = Math.max(...FRAGMENT_SLOTS.map((slot) => slot.x + slot.w * CELL)) + 16;
  const naturalHeight = Math.max(...FRAGMENT_SLOTS.map((slot) => slot.y + slot.h * CELL)) + 16;
  const scale = box.width > 1 && box.height > 1
    ? Math.min(box.width / naturalWidth, box.height / naturalHeight)
    : 1;
  useEffect(() => () => onHover(null), [onHover]);
  return (
    <div className="board-fit" ref={ref} onMouseLeave={() => onHover(null)}>
      <div className="special-board fragment-slots" style={{ width: naturalWidth * scale, height: naturalHeight * scale }}>
        {FRAGMENT_SLOTS.map((slot) => (
          <div
            key={slot.name}
            className="slot"
            title={slot.name}
            style={{
              left: slot.x * scale,
              top: slot.y * scale,
              width: slot.w * CELL * scale,
              height: slot.h * CELL * scale,
            }}
          />
        ))}
        {FRAGMENT_SLOTS.map((slot) => {
          const item = byName.get(slot.name);
          if (!item) return null;
          return (
            <StashCell
              key={item.instanceId}
              item={item}
              prices={prices}
              selected={selected.includes(item.instanceId)}
              compact={CELL * scale < 48}
              style={{
                left: slot.x * scale,
                top: slot.y * scale,
                width: slot.w * CELL * scale - 4,
                height: slot.h * CELL * scale - 4,
              }}
              onClick={(event) => onSelect(item.instanceId, event, order)}
              onHover={(x, y) => onHover(item, x, y)}
            />
          );
        })}
      </div>
      {unplaced.length > 0 && (
        <div className="special-overflow">
          {unplaced.map((item) => (
            <StashCell
              key={item.instanceId}
              item={item}
              prices={prices}
              selected={selected.includes(item.instanceId)}
              compact={false}
              style={{ width: 64, height: 64 }}
              onClick={(event) => onSelect(item.instanceId, event, order)}
              onHover={(x, y) => onHover(item, x, y)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function TabletGrid({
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
  onSelect: (id: string, event: PickEvent, order: string[]) => void;
  onHover: (item: ItemSnapshot | null, x?: number, y?: number) => void;
}) {
  const { ref, box } = useStageBox();
  const cols = Math.max(1, tab.cols || 12);
  const rows = Math.max(1, tab.rows || 8);
  const size = fitCell(box.width, box.height, cols, rows);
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
            style={{ left: item.x * size, top: item.y * size, width: item.w * size - 4, height: item.h * size - 4 }}
            onClick={(event) => onSelect(item.instanceId, event, order)}
            onHover={(x, y) => onHover(item, x, y)}
          />
        ))}
      </div>
    </div>
  );
}
