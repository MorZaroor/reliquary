import { useEffect } from "react";
import type { ItemSnapshot, PriceQuote, StashTab } from "../core/types";
import { StashCell } from "./itemCard";
import { fitScale, useStageBox } from "./stageBox";

type Slot = { x: number; y: number; name: string };
type LayoutId = "currency" | "runes";

const SLOT = 76;

const CURRENCY: Slot[] = [
  [0, 0, "Orb of Transmutation"],
  [0, 90, "Orb of Augmentation"],
  [0, 180, "Regal Orb"],
  [0, 270, "Exalted Orb"],
  [0, 360, "Chaos Orb"],
  [81, 0, "Greater Orb of Transmutation"],
  [81, 90, "Greater Orb of Augmentation"],
  [81, 180, "Greater Regal Orb"],
  [81, 270, "Greater Exalted Orb"],
  [81, 360, "Greater Chaos Orb"],
  [162, 0, "Perfect Orb of Transmutation"],
  [162, 90, "Perfect Orb of Augmentation"],
  [162, 180, "Perfect Regal Orb"],
  [162, 270, "Perfect Exalted Orb"],
  [162, 360, "Perfect Chaos Orb"],
  [270, 0, "Orb of Alchemy"],
  [270, 90, "Orb of Chance"],
  [315, 180, "Mirror of Kalandra"],
  [360, 0, "Vaal Orb"],
  [360, 90, "Fracturing Orb"],
  [405, 180, "Hinekora's Lock"],
  [450, 0, "Orb of Annulment"],
  [450, 90, "Divine Orb"],
  [558, 0, "Lesser Jeweller's Orb"],
  [639, 0, "Greater Jeweller's Orb"],
  [720, 0, "Perfect Jeweller's Orb"],
  [720, 90, "Artificer's Orb"],
  [540, 207, "Arcanist's Etcher"],
  [630, 207, "Armourer's Scrap"],
  [720, 207, "Blacksmith's Whetstone"],
  [630, 297, "Glassblower's Bauble"],
  [720, 297, "Gemcutter's Prism"],
  [720, 414, "Scroll of Wisdom"],
  [225, 531, "Transmutation Shard"],
  [315, 531, "Regal Shard"],
  [405, 531, "Chance Shard"],
  [495, 531, "Artificer's Shard"],
  [117, 630, ""],
  [198, 630, ""],
  [279, 630, "Gnawed Jawbone"],
  [360, 630, "Gnawed Rib"],
  [441, 630, "Gnawed Collarbone"],
  [522, 630, ""],
  [603, 630, ""],
  [117, 711, ""],
  [198, 711, ""],
  [279, 711, ""],
  [360, 711, ""],
  [441, 711, "Scarlet Hide"],
  [522, 711, "Vermilion Gold"],
  [603, 711, "Crimson Iron"],
].map(([x, y, name]) => ({ x: Number(x), y: Number(y), name: String(name) }));

const RUNES: Slot[] = [
  [0, 0, "Lesser Desert Rune"],
  [0, 90, "Lesser Iron Rune"],
  [0, 180, "Lesser Rebirth Rune"],
  [0, 270, "Lesser Robust Rune"],
  [0, 360, "Lesser Vision Rune"],
  [81, 0, "Desert Rune"],
  [81, 90, "Iron Rune"],
  [81, 180, "Rebirth Rune"],
  [81, 270, "Robust Rune"],
  [81, 360, "Vision Rune"],
  [162, 0, "Greater Desert Rune"],
  [162, 90, "Greater Iron Rune"],
  [162, 180, "Greater Rebirth Rune"],
  [162, 270, "Greater Robust Rune"],
  [162, 360, "Greater Vision Rune"],
  [279, 0, "Lesser Glacial Rune"],
  [279, 90, "Lesser Body Rune"],
  [279, 180, "Lesser Inspiration Rune"],
  [279, 270, "Lesser Adept Rune"],
  [279, 360, "Lesser Ward Rune"],
  [360, 0, "Glacial Rune"],
  [360, 90, "Body Rune"],
  [360, 180, "Inspiration Rune"],
  [360, 270, "Adept Rune"],
  [360, 360, "Ward Rune"],
  [441, 0, "Greater Glacial Rune"],
  [441, 90, "Greater Body Rune"],
  [441, 180, "Greater Inspiration Rune"],
  [441, 270, "Greater Adept Rune"],
  [441, 360, "Greater Ward Rune"],
  [558, 0, "Lesser Storm Rune"],
  [558, 90, "Lesser Mind Rune"],
  [558, 180, "Lesser Stone Rune"],
  [558, 270, "Lesser Resolve Rune"],
  [558, 360, "Warding Rune of Hollowing"],
  [639, 0, "Storm Rune"],
  [639, 90, "Mind Rune"],
  [639, 180, "Rune of the Hunt"],
  [639, 270, "Resolve Rune"],
  [639, 360, "Charging Rune"],
  [720, 0, "Greater Storm Rune"],
  [720, 90, "Greater Mind Rune"],
  [720, 180, "Greater Stone Rune"],
  [720, 270, "Greater Resolve Rune"],
  [720, 360, "Greater Charging Rune"],
  [0, 468, "Greater Rune of Leadership"],
  [90, 468, "Greater Rune of Tithing"],
  [180, 468, "Greater Rune of Alacrity"],
  [270, 468, "Greater Rune of Nobility"],
  [540, 468, "Farrul's Rune of the Hunt"],
  [630, 468, "Thane Myrk's Rune of Summer"],
  [720, 468, "Lady Hestra's Rune of Winter"],
  [0, 558, "Thane Leld's Rune of Spring"],
  [90, 558, "Fenumus' Rune of Agony"],
  [180, 558, "Thane Girt's Rune of Wildness"],
  [270, 558, "Hedgewitch Assandra's Rune of Wisdom"],
  [360, 558, "Saqawal's Rune of the Sky"],
  [450, 558, "The Greatwolf's Rune of Willpower"],
  [540, 558, "Craiceann's Rune of Recovery"],
  [630, 558, "Craiceann's Rune of Warding"],
  [720, 558, "Countess Seske's Rune of Archery"],
  [0, 648, "Saqawal's Rune of Erosion"],
  [90, 648, "Saqawal's Rune of Memory"],
  [180, 648, "The Greatwolf's Rune of Claws"],
  [270, 648, "Courtesan Mannan's Rune of Cruelty"],
  [360, 648, "Thane Grannell's Rune of Mastery"],
  [450, 648, "Fenumus' Rune of Spinning"],
  [540, 648, "Fenumus' Rune of Draining"],
  [630, 648, "Farrul's Rune of Grace"],
  [720, 648, "Farrul's Rune of the Chase"],
].map(([x, y, name]) => ({ x: Number(x), y: Number(y), name: String(name) }));

const RUNE_SECTIONS = ["Runes", "Soul Cores", "Idols", "Kalguuran", "Augments"];

export function specialLayoutFor(tab: StashTab): LayoutId | null {
  const name = tab.name.trim().toLowerCase();
  if (name === "currency") return "currency";
  if (name === "runes") return "runes";
  return null;
}

function slotsFor(layout: LayoutId): Slot[] {
  return layout === "currency" ? CURRENCY : RUNES;
}

function naturalSize(layout: LayoutId, slots: Slot[]) {
  return {
    width: Math.max(...slots.map((slot) => slot.x + SLOT), layout === "currency" ? 520 : SLOT),
    height: Math.max(...slots.map((slot) => slot.y + SLOT), layout === "currency" ? 520 : SLOT),
  };
}

function slotName(slot: Slot): string {
  return slot.name.trim().toLowerCase();
}

function itemNames(item: ItemSnapshot): string[] {
  return [item.baseType, item.name].map((name) => name.trim().toLowerCase()).filter(Boolean);
}

export function SpecialBoard({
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
  onSelect: (id: string, event: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }, order: string[]) => void;
  onHover: (item: ItemSnapshot | null, x?: number, y?: number) => void;
}) {
  const layout = specialLayoutFor(tab) ?? "currency";
  const slots = slotsFor(layout);
  const placed = items.filter((item) => item.tabId === tab.id);
  const byName = new Map<string, ItemSnapshot>();
  const unplaced: ItemSnapshot[] = [];
  for (const item of placed) {
    const names = itemNames(item);
    const slot = slots.find((entry) => names.includes(slotName(entry)));
    if (!slot || byName.has(slotName(slot))) {
      unplaced.push(item);
      continue;
    }
    byName.set(slotName(slot), item);
  }
  const order = [...byName.values(), ...unplaced].map((item) => item.instanceId);
  const { ref, box } = useStageBox();
  const natural = naturalSize(layout, slots);
  const scale = fitScale(box.width, box.height, natural.width, natural.height);
  const size = SLOT * scale;
  const width = natural.width * scale;
  const height = natural.height * scale;
  useEffect(() => () => onHover(null), [onHover, tab.id]);
  return (
    <div className="special-wrap" onMouseLeave={() => onHover(null)}>
      {layout === "runes" && (
        <div className="rune-sockets" aria-hidden>
          {RUNE_SECTIONS.map((section, index) => (
            <span key={section} className={index === 0 ? "on" : ""} title={section} />
          ))}
        </div>
      )}
      <div className="board-fit" ref={ref}>
        <div className="special-board" style={{ width, height }}>
          {layout === "currency" && <div className="well" style={{ left: 292 * scale, top: 262 * scale, width: 210 * scale, height: 238 * scale }} />}
          {slots.map((slot) => (
            <div key={`${slot.x},${slot.y}`} className="slot" style={{ left: slot.x * scale, top: slot.y * scale, width: size, height: size }} />
          ))}
          {slots.map((slot) => {
            const item = slot.name ? byName.get(slotName(slot)) : undefined;
            if (!item) return null;
            return (
              <StashCell
                key={item.instanceId}
                item={item}
                prices={prices}
                selected={selected.includes(item.instanceId)}
                compact={size < 48}
                style={{ left: slot.x * scale, top: slot.y * scale, width: size - 2, height: size - 2 }}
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
                compact={size < 48}
                style={{ width: size - 2, height: size - 2 }}
                onClick={(event) => onSelect(item.instanceId, event, order)}
                onHover={(x, y) => onHover(item, x, y)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
