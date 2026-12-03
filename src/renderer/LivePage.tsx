import { useEffect, useState } from "react";
import { bridge } from "./bridge-client";
import { parseTradeSearchUrl } from "../core/liveSearch";
import type { AppState, LiveHit, LiveSearch, LiveStatus } from "../core/types";

const api = bridge();

export function LivePage({ state }: { state: AppState }) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [fetchLimit, setFetchLimit] = useState("10");
  const [error, setError] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [watching, setWatching] = useState(false);
  const [statuses, setStatuses] = useState<Record<string, LiveStatus>>({});
  const [hits, setHits] = useState<Record<string, LiveHit[]>>({});
  const [travelError, setTravelError] = useState("");
  const [travelingId, setTravelingId] = useState<string | null>(null);
  const [forcingId, setForcingId] = useState<string | null>(null);
  const searches = state.settings.liveSearches ?? [];

  useEffect(() => {
    let alive = true;
    const stop = api.onLive((event) => {
      if (!alive) return;
      if (event.type === "status") {
        setStatuses((current) => ({ ...current, [event.status.searchId]: event.status }));
        return;
      }
      const hit = event.hit;
      setHits((current) => {
        const list = current[hit.searchId] ?? [];
        const index = list.findIndex((row) => row.listingId === hit.listingId);
        const next = index >= 0
          ? list.map((row, rowIndex) => (rowIndex === index ? hit : row))
          : [hit, ...list].slice(0, 40);
        return { ...current, [hit.searchId]: next };
      });
      if (hit.fetched) playHit();
    });
    return () => {
      alive = false;
      stop();
    };
  }, []);

  function resetForm() {
    setEditingId(null);
    setName("");
    setUrl("");
    setFetchLimit("10");
    setError("");
  }

  function limitValue(): number {
    const parsed = Number.parseInt(fetchLimit, 10);
    return Number.isFinite(parsed) ? Math.max(0, parsed) : 10;
  }

  async function persist(next: LiveSearch[]) {
    await api.updateSettings({ liveSearches: next });
  }

  async function submitSearch() {
    const parsed = parseTradeSearchUrl(url);
    if (!parsed) {
      setError("Paste a trade2 search link.");
      return;
    }
    const label = name.trim() || `${parsed.league} search`;
    const trimmedUrl = url.trim();
    const nextLimit = limitValue();
    if (editingId) {
      await persist(searches.map((entry) => (
        entry.id === editingId ? { ...entry, name: label, url: trimmedUrl, fetchLimit: nextLimit } : entry
      )));
    } else {
      const entry: LiveSearch = { id: `live-${Date.now()}`, name: label, url: trimmedUrl, fetchLimit: nextLimit };
      await persist([...searches, entry]);
    }
    resetForm();
  }

  return (
    <section className="live-page">
      <header>
        <h2>Live searches</h2>
        <p className="muted">
          Each search has its own socket and its own hit list. New listings are fetched once, up to that search’s limit. Clear the list to reset the limit.
        </p>
      </header>
      <form
        className="live-add"
        onSubmit={(event) => {
          event.preventDefault();
          void submitSearch();
        }}
      >
        <input placeholder="Name" value={name} onChange={(event) => setName(event.target.value)} />
        <input placeholder="https://www.pathofexile.com/trade2/search/..." value={url} onChange={(event) => setUrl(event.target.value)} />
        <input
          className="live-limit"
          type="number"
          min={0}
          title="How many new listings to fetch before you clear this list"
          aria-label="Fetch limit"
          value={fetchLimit}
          onChange={(event) => setFetchLimit(event.target.value)}
        />
        <button className="primary" type="submit">{editingId ? "Save search" : "Add search"}</button>
        {editingId && (
          <button type="button" onClick={resetForm}>Cancel edit</button>
        )}
      </form>
      {error && <p className="queue error">{error}</p>}
      <div className="live-actions">
        <button
          className="primary"
          disabled={!searches.length || watching}
          onClick={() => {
            setWatching(true);
            setStatuses({});
            void (async () => {
              await persist(searches.map((search) => ({ ...search, fetchLimit: search.fetchLimit ?? 10 })));
              await api.startLiveWatch();
            })();
          }}
        >
          Watch
        </button>
        <button
          disabled={!watching}
          onClick={() => {
            setWatching(false);
            void api.stopLiveWatch();
          }}
        >
          Stop watching
        </button>
        <span className="muted">{state.authed ? "Trade signed in" : "Sign in on Settings before watching."}</span>
      </div>
      {travelError && <p className="queue error">{travelError}</p>}
      <div className="live-searches">
        {searches.map((search) => {
          const status = statuses[search.id];
          const rows = hits[search.id] ?? [];
          const limit = search.fetchLimit ?? 10;
          return (
            <section key={search.id} className="live-search">
              <div className="live-search-head">
                <div>
                  <strong>{search.name}</strong>
                  <span className={status?.status === "error" ? "queue error" : "muted"}>
                    {` · fetch ${limit}`}
                    {status ? ` · ${status.status}${status.detail ? ` · ${status.detail}` : ""}` : ""}
                  </span>
                </div>
                <div className="live-row-actions">
                  <button onClick={() => {
                    setHits((current) => ({ ...current, [search.id]: [] }));
                    void api.clearLiveHits(search.id);
                  }}>Clear list</button>
                  <button onClick={() => {
                    setEditingId(search.id);
                    setName(search.name);
                    setUrl(search.url);
                    setFetchLimit(String(limit));
                    setError("");
                  }}>Edit</button>
                  <button onClick={() => void persist(searches.filter((entry) => entry.id !== search.id))}>Remove</button>
                </div>
              </div>
              <ul className="live-list">
                {rows.map((hit) => (
                  <li key={hit.id} className="live-hit">
                    <div>
                      {hit.fetched ? (
                        <>
                          <strong>{hit.itemName}</strong>
                          <span> · {hit.price}</span>
                          {hit.ilvl != null && <span className="muted"> · Item level {hit.ilvl}</span>}
                          {hit.lines.length > 0 && (
                            <ul className="live-mods">
                              {hit.lines.map((line, index) => <li key={`${hit.id}-${index}`}>{line}</li>)}
                            </ul>
                          )}
                        </>
                      ) : (
                        <>
                          <strong>Listing {hit.listingId}</strong>
                          <p className="muted">Past this search’s fetch limit.</p>
                        </>
                      )}
                    </div>
                    <div className="live-row-actions">
                      {!hit.fetched && (
                        <button
                          type="button"
                          disabled={forcingId === hit.id}
                          onClick={() => {
                            setTravelError("");
                            setForcingId(hit.id);
                            void api.forceFetchLive(search.id, hit.listingId).catch((failure: unknown) => {
                              setTravelError(failure instanceof Error ? failure.message : "Could not fetch that listing.");
                            }).finally(() => setForcingId((current) => (current === hit.id ? null : current)));
                          }}
                        >
                          Force fetch anyway
                        </button>
                      )}
                      {hit.fetched && (
                        <button
                          type="button"
                          disabled={!hit.token || travelingId === hit.id}
                          onClick={() => {
                            if (!hit.token) return;
                            setTravelError("");
                            setTravelingId(hit.id);
                            void api.travelToHideout(hit.token).catch((travelFailure: unknown) => {
                              setTravelError(travelFailure instanceof Error ? travelFailure.message : "Hideout travel failed.");
                            }).finally(() => setTravelingId((current) => (current === hit.id ? null : current)));
                          }}
                        >
                          Travel to hideout
                        </button>
                      )}
                    </div>
                  </li>
                ))}
                {!rows.length && (
                  <li className="muted">
                    {status?.status === "error"
                      ? status.detail || "The live search stopped."
                      : status?.status === "live"
                        ? "Watching. New listings will show here."
                        : status?.status === "connecting"
                          ? "Connecting…"
                          : "Nothing yet."}
                  </li>
                )}
              </ul>
            </section>
          );
        })}
        {!searches.length && <p className="muted">No searches saved.</p>}
      </div>
    </section>
  );
}

function playHit() {
  const context = new AudioContext();
  const tone = context.createOscillator();
  const gain = context.createGain();
  tone.type = "square";
  tone.frequency.value = 880;
  gain.gain.value = 0.06;
  tone.connect(gain);
  gain.connect(context.destination);
  tone.start();
  tone.frequency.setValueAtTime(523, context.currentTime + 0.14);
  tone.stop(context.currentTime + 0.32);
  tone.onended = () => void context.close();
}
