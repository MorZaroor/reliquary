import { useState } from "react";
import { displayQuoteAmount, formatAmount, type CurrencyDisplayRates } from "../core/format";
import { isInventoryCurrency, quoteForItem } from "../core/inventory";
import { isCurrencyTabName } from "../core/market";
import type { ItemLine, ItemSnapshot, LineGroup, PriceCurrency, PriceQuote } from "../core/types";

export interface PriceDisplay {
  currency: PriceCurrency;
  rates: CurrencyDisplayRates;
}
import { itemArt } from "./itemIcons";

function irradiatedValue(item: ItemSnapshot): number | null {
  const line = [...item.implicits, ...item.lines].find((entry) => /irradiat/i.test(entry.text));
  const value = line?.values[0];
  return value != null && value < 1000 ? value : null;
}

export function displayName(item: ItemSnapshot): string {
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

export function LineGroups({ item }: { item: ItemSnapshot }) {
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

export function ItemMark({ item }: { item: ItemSnapshot }) {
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

export function itemPriceFace(
  item: ItemSnapshot,
  prices: Record<string, PriceQuote>,
  display?: PriceDisplay,
): { kind: "price"; amount: string; currency: string } | { kind: "tag"; text: string } | null {
  const quote = quoteForItem(item, prices);
  if (quote && quote.linesSkipped.length === 0) {
    const shown = display ? displayQuoteAmount(quote, display.currency, display.rates) : { amount: quote.amount, currency: quote.currency };
    return { kind: "price", amount: formatAmount(shown.amount), currency: shown.currency };
  }
  if (isInventoryCurrency(item) || isCurrencyTabName(item.tabName)) return null;
  if (!item.identified) return { kind: "tag", text: "ID first" };
  return { kind: "tag", text: "Unpriced" };
}

export function ItemPriceBadge({ item, prices, display }: { item: ItemSnapshot; prices: Record<string, PriceQuote>; display?: PriceDisplay }) {
  const face = itemPriceFace(item, prices, display);
  if (!face) return null;
  if (face.kind === "price") {
    return (
      <span className="inv-price">
        <strong>{face.amount}</strong>
        <small>{face.currency}</small>
      </span>
    );
  }
  return <span className="inv-tag">{face.text}</span>;
}

export function StashCell({
  item,
  prices,
  selected,
  compact,
  style,
  onClick,
  onHover,
  display,
}: {
  item: ItemSnapshot;
  prices: Record<string, PriceQuote>;
  selected: boolean;
  compact: boolean;
  style: { left?: number; top?: number; width: number; height: number };
  onClick: (event: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) => void;
  onHover: (x: number, y: number) => void;
  display?: PriceDisplay;
}) {
  const face = itemPriceFace(item, prices, display);
  const priced = Boolean(quoteForItem(item, prices));
  const skipUnpriced = isInventoryCurrency(item) || isCurrencyTabName(item.tabName);
  return (
    <button
      type="button"
      className={`cell rarity-${item.rarity.toLowerCase()} ${priced || skipUnpriced ? "" : "unpriced"} ${selected ? "selected" : ""} ${compact ? "compact" : ""} ${face ? "has-face" : ""}`}
      style={style}
      title={priced || skipUnpriced ? undefined : "Not price checked"}
      onClick={onClick}
      onMouseEnter={(event) => onHover(event.clientX, event.clientY)}
      onMouseMove={(event) => onHover(event.clientX, event.clientY)}
    >
      <ItemMark item={item} />
      <ItemPriceBadge item={item} prices={prices} display={display} />
    </button>
  );
}

export function ItemThumb({ item }: { item: ItemSnapshot }) {
  const src = itemArt(displayName(item), item.baseType, item.rarity);
  if (src) return <img className="thumb" src={src} alt="" />;
  if (item.icon === "tablet" && displayName(item) === "Irradiated Tablet") return <TabletGlyph value={irradiatedValue(item)} />;
  return <span className="thumb thumb-empty" aria-hidden />;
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

export function ItemHover({ item, x, y, price }: { item: ItemSnapshot; x: number; y: number; price: string | null }) {
  const width = 320;
  const left = Math.max(8, Math.min(x + 16, window.innerWidth - width - 8));
  const top = y > window.innerHeight - 220 ? Math.max(8, y - 220) : Math.min(y + 16, window.innerHeight - 48);
  return (
    <aside className="hover-card" style={{ left, top, width }}>
      <ItemStats item={item} price={price} />
    </aside>
  );
}

export function ItemStats({ item, price }: { item: ItemSnapshot; price: string | null }) {
  const base = displayName(item) === item.baseType || item.baseType === "Generic Augment" ? null : item.baseType;
  return (
    <article>
      <p className={`rarity-${item.rarity.toLowerCase()}`}>{item.rarity}</p>
      <h2><ItemThumb item={item} />{displayName(item)}</h2>
      <p className="muted">
        {base ? `${base} · ` : ""}ilvl {item.ilvl || "—"}
        {item.corrupted ? " · corrupted" : ""}
        {item.stackSize > 1 ? ` · stack ${item.stackSize}` : ""}
      </p>
      <LineGroups item={item} />
      {price && <p className="price">{price}</p>}
    </article>
  );
}
