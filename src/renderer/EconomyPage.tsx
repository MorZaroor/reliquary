import { useEffect, useMemo, useRef, useState } from "react";
import { bridge } from "./bridge-client";
import {
  ECONOMY_CATEGORIES,
  economyIcon,
  economyValue,
  formatEconomyAmount,
  type EconomyCategoryId,
  type EconomyCoin,
  type EconomyListing,
  type EconomySnapshot,
} from "../core/economy";
import type { EconomyItemInfo } from "../core/economyItems";
import { formatAmount } from "../core/format";

const api = bridge();

type SortKey = "name" | "divine" | "chaos" | "volume" | "change";

function compare(left: EconomyListing, right: EconomyListing, key: SortKey, direction: 1 | -1): number {
  if (key === "name") return left.name.localeCompare(right.name) * direction;
  const value = (item: EconomyListing) => item[key];
  const a = value(left);
  const b = value(right);
  if (a == null && b == null) return left.name.localeCompare(right.name);
  if (a == null) return 1;
  if (b == null) return -1;
  return (a - b) * direction || left.name.localeCompare(right.name);
}

function whenSaved(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "saved";
  return `saved ${date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`;
}

function Coin({ amount, coin }: { amount: number; coin: EconomyCoin }) {
  const icon = economyIcon(coin.icon);
  return (
    <span className="economy-coin" title={coin.name}>
      <b>{formatEconomyAmount(amount)}</b>
      {icon ? <img src={icon} alt="" /> : <i>{coin.name}</i>}
    </span>
  );
}

function Spark({ points, up }: { points: number[]; up: boolean }) {
  if (points.length < 2) return null;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const path = points.map((value, index) => {
    const x = (index / (points.length - 1)) * 72;
    const y = 22 - ((value - min) / span) * 18;
    return `${index === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join(" ");
  return (
    <svg className={up ? "up" : "down"} width="72" height="24" viewBox="0 0 72 24" aria-hidden="true">
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

export function EconomyPage({ league }: { league: string }) {
  const [category, setCategory] = useState<EconomyCategoryId>("Currency");
  const [snapshot, setSnapshot] = useState<EconomySnapshot | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; direction: 1 | -1 }>({ key: "divine", direction: -1 });
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<"one" | "all" | null>(null);
  const [bulkLabel, setBulkLabel] = useState<string | null>(null);
  const categoryRef = useRef(category);
  const leagueRef = useRef(league);
  categoryRef.current = category;
  leagueRef.current = league;
  const [error, setError] = useState<string | null>(null);
  const [hover, setHover] = useState<{ item: EconomyListing; x: number; y: number } | null>(null);
  const [infos, setInfos] = useState<Record<string, EconomyItemInfo>>({});
  const [infoState, setInfoState] = useState<"loading" | "ready" | "missing">("loading");
  const label = ECONOMY_CATEGORIES.find((entry) => entry.id === category)?.label ?? category;
  const current = snapshot && snapshot.category === category && snapshot.league === league ? snapshot : null;
  const currencies = current?.currencies ?? {};
  const divineCoin = currencies.divine ?? { name: "Divine Orb", icon: null };
  const chaosCoin = currencies.chaos ?? { name: "Chaos Orb", icon: null };

  useEffect(() => api.onEconomyRefresh((step) => {
    setBulkLabel(`${step.label} ${step.index + 1}/${step.total}`);
    if (step.snapshot && step.league === leagueRef.current && step.category === categoryRef.current) {
      setSnapshot(step.snapshot);
    }
  }), []);

  useEffect(() => {
    let gone = false;
    void api.readEconomyItems().then((items) => {
      if (gone) return;
      setInfos(items);
      setInfoState("ready");
    }).catch(() => {
      if (!gone) setInfoState("missing");
    });
    return () => {
      gone = true;
    };
  }, []);

  useEffect(() => {
    let gone = false;
    setLoading(true);
    setError(null);
    setHover(null);
    void api.readEconomy(league, category).then((saved) => {
      if (gone) return;
      setSnapshot((shown) => {
        const same = shown?.league === league && shown.category === category;
        if (same && (!saved || shown.fetchedAt >= saved.fetchedAt)) return shown;
        return saved;
      });
    }).catch((reason: unknown) => {
      if (!gone) {
        setSnapshot(null);
        setError(reason instanceof Error ? reason.message : "The saved prices could not be read.");
      }
    }).finally(() => {
      if (!gone) setLoading(false);
    });
    return () => {
      gone = true;
    };
  }, [league, category]);

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const items = (current?.items ?? []).filter((item) => !needle || item.name.toLowerCase().includes(needle));
    return [...items].sort((left, right) => compare(left, right, sort.key, sort.direction));
  }, [current, query, sort]);

  function toggleSort(key: SortKey) {
    setSort((currentSort) => currentSort.key === key
      ? { key, direction: currentSort.direction === 1 ? -1 : 1 }
      : { key, direction: key === "name" ? 1 : -1 });
  }

  async function refresh() {
    setBusy("one");
    setError(null);
    try {
      setSnapshot(await api.refreshEconomy(league, category));
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "The prices could not be loaded.");
    } finally {
      setBusy(null);
    }
  }

  async function refreshAll() {
    setBusy("all");
    setError(null);
    setBulkLabel(`1/${ECONOMY_CATEGORIES.length}`);
    try {
      await api.refreshAllEconomy(league);
      const saved = await api.readEconomy(leagueRef.current, categoryRef.current);
      setSnapshot(saved);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "The prices could not be loaded.");
    } finally {
      setBusy(null);
      setBulkLabel(null);
    }
  }

  const mark = (key: SortKey) => sort.key === key ? (sort.direction < 0 ? " ↓" : " ↑") : "";
  const hovered = hover ? economyValue(hover.item, currencies) : null;
  const hoverInfo = hover ? infos[hover.item.name] ?? null : null;
  const hoverWidth = 380;
  const hoverLeft = hover ? Math.max(8, Math.min(hover.x + 16, window.innerWidth - hoverWidth - 8)) : 0;
  const hoverTop = hover ? (hover.y > window.innerHeight * 0.55 ? Math.max(8, hover.y - 360) : Math.min(hover.y + 16, window.innerHeight - 48)) : 0;

  return (
    <section className="economy-page">
      <aside className="economy-side">
        <p className="mark">poe.ninja</p>
        <nav aria-label="Economy categories">
          {ECONOMY_CATEGORIES.map((entry) => (
            <button
              key={entry.id}
              type="button"
              aria-current={entry.id === category ? "page" : undefined}
              className={entry.id === category ? "on" : ""}
              onClick={() => setCategory(entry.id)}
            >
              {entry.label}
            </button>
          ))}
        </nav>
      </aside>
      <div className="economy-main">
        <div className="economy-head">
          <div>
            <h2>{label}</h2>
            <p className="muted">{league}{current ? ` · ${current.items.length} ${whenSaved(current.fetchedAt)}` : loading ? " · reading saved prices" : " · not saved yet"}</p>
          </div>
          <div className="economy-actions">
            <button type="button" className="primary" onClick={() => void refresh()} disabled={busy !== null || !league}>
              {busy === "one" ? "Refreshing…" : "Refresh"}
            </button>
            <button type="button" onClick={() => void refreshAll()} disabled={busy !== null || !league}>
              {busy === "all" ? (bulkLabel ?? "Refreshing all…") : "Refresh all"}
            </button>
          </div>
        </div>
        <div className="economy-bar">
          <input
            value={query}
            placeholder="Filter by name"
            aria-label={`Search ${label}`}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        {error && <p className="economy-error">{error}</p>}
        {!current && !loading && !error && (
          <p className="muted">No saved prices for {label} in {league}. Press Refresh to load them.</p>
        )}
        {current && current.items.length === 0 && !query && (
          <p className="muted">poe.ninja listed no {label.toLowerCase()} in {league}.</p>
        )}
        {current && current.items.length > 0 && rows.length === 0 && (
          <p className="muted">Nothing matches that search.</p>
        )}
        {rows.length > 0 && (
          <div className="economy-scroll">
            <table className="economy-table">
              <thead>
                <tr>
                  <th><button type="button" onClick={() => toggleSort("name")}>Name{mark("name")}</button></th>
                  <th><button type="button" onClick={() => toggleSort("divine")}>Value{mark("divine")}</button></th>
                  <th className="num"><button type="button" onClick={() => toggleSort("divine")}>Divine{mark("divine")}</button></th>
                  <th className="num"><button type="button" onClick={() => toggleSort("chaos")}>Chaos{mark("chaos")}</button></th>
                  <th className="num"><button type="button" title="Traded volume, in divine orbs" onClick={() => toggleSort("volume")}>Volume{mark("volume")}</button></th>
                  <th className="num"><button type="button" onClick={() => toggleSort("change")}>Last 7 days{mark("change")}</button></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((item) => {
                  const value = economyValue(item, currencies);
                  const icon = economyIcon(item.icon);
                  return (
                    <tr key={item.id}>
                      <td
                        className="economy-name"
                        onMouseEnter={(event) => setHover({ item, x: event.clientX, y: event.clientY })}
                        onMouseMove={(event) => setHover({ item, x: event.clientX, y: event.clientY })}
                        onMouseLeave={() => setHover(null)}
                      >
                        {icon && <img src={icon} alt="" />}
                        {item.name}
                      </td>
                      <td className="economy-value">
                        {value && (
                          <>
                            <Coin amount={value.payAmount} coin={value.pay} />
                            <Coin amount={value.receiveAmount} coin={value.receive} />
                          </>
                        )}
                      </td>
                      <td className="num"><Coin amount={item.divine} coin={divineCoin} /></td>
                      <td className="num">{item.chaos == null ? "—" : <Coin amount={item.chaos} coin={chaosCoin} />}</td>
                      <td className="num">{item.volume == null ? "—" : <Coin amount={item.volume} coin={divineCoin} />}</td>
                      <td className={`num economy-change${item.change == null ? "" : item.change < 0 ? " down" : " up"}`}>
                        <Spark points={item.trend ?? []} up={(item.change ?? 0) >= 0} />
                        {item.change == null ? "—" : `${item.change > 0 ? "+" : ""}${formatAmount(item.change)}%`}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {hover && (
        <aside className="hover-card economy-hover" style={{ left: hoverLeft, top: hoverTop, width: hoverWidth }}>
          {economyIcon(hover.item.icon) && <img src={economyIcon(hover.item.icon) ?? undefined} alt="" />}
          <h2 className={hoverInfo?.itemClass.includes("Gem") ? "gem" : "currency"}>{hover.item.name}</h2>
          {hoverInfo?.stackSize != null && <p className="economy-stack">Stack Size: <b>1/{hoverInfo.stackSize}</b></p>}
          {hoverInfo?.implicits.map((line) => <p key={line} className="economy-implicit">{line}</p>)}
          {hoverInfo?.description && <p className="economy-desc">{hoverInfo.description}</p>}
          {hoverInfo?.support && <p className="economy-support">{hoverInfo.support}</p>}
          {hoverInfo && hoverInfo.effects.length > 0 && (
            <div className="economy-effects">
              {hoverInfo.effects.map((effect) => (
                <div key={effect.slot}>
                  <h3>{effect.slot}</h3>
                  {effect.lines.map((line, index) => <p key={`${effect.slot}-${index}`}>{line}</p>)}
                </div>
              ))}
            </div>
          )}
          {hoverInfo?.directions && <p className="economy-directions">{hoverInfo.directions}</p>}
          {hoverInfo?.flavour && <p className="economy-flavour">{hoverInfo.flavour}</p>}
          {!hoverInfo && infoState === "loading" && <p className="muted">Item text is loading.</p>}
          {hovered && (
            <p className="economy-hover-trade">
              <Coin amount={hovered.payAmount} coin={hovered.pay} />
              <span>for</span>
              <Coin amount={hovered.receiveAmount} coin={hovered.receive} />
            </p>
          )}
        </aside>
      )}
    </section>
  );
}
