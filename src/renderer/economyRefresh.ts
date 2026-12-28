import { economyRefreshAllLabel, type EconomyRefreshProgress, type EconomyRefreshStep } from "../core/economy";
import { bridge } from "./bridge-client";

export type EconomyRefreshAllState = {
  running: boolean;
  label: string | null;
  error: string | null;
  finishedAt: number;
};

const idle: EconomyRefreshAllState = { running: false, label: null, error: null, finishedAt: 0 };

let state: EconomyRefreshAllState = idle;
const listeners = new Set<() => void>();
let watching = false;
let stopWatching: (() => void) | null = null;
let inflight: Promise<void> | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;

function emit(): void {
  for (const listener of listeners) listener();
}

function setState(next: EconomyRefreshAllState): void {
  state = next;
  emit();
}

function applyStep(step: EconomyRefreshStep): void {
  setState({
    running: true,
    label: economyRefreshAllLabel(step),
    error: null,
    finishedAt: state.finishedAt,
  });
}

function stopPoll(): void {
  if (pollTimer == null) return;
  clearInterval(pollTimer);
  pollTimer = null;
}

function finish(error: string | null): void {
  stopPoll();
  inflight = null;
  setState({ running: false, label: null, error, finishedAt: Date.now() });
}

async function pollMainProgress(): Promise<void> {
  if (inflight) return;
  try {
    const progress = await bridge().readEconomyRefreshProgress();
    syncEconomyRefreshProgress(progress);
  } catch {
    /* keep the last shown step until the next poll */
  }
}

function ensurePoll(): void {
  if (pollTimer != null || inflight) return;
  pollTimer = setInterval(() => {
    void pollMainProgress();
  }, 400);
}

/** Keep receiving category steps after the Economy page unmounts. */
export function watchEconomyRefreshAll(): void {
  if (watching) return;
  watching = true;
  stopWatching = bridge().onEconomyRefresh((step) => {
    applyStep(step);
  });
}

export function getEconomyRefreshAllState(): EconomyRefreshAllState {
  return state;
}

export function subscribeEconomyRefreshAll(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Restore button progress from the main-process refresh that kept running. */
export function syncEconomyRefreshProgress(progress: EconomyRefreshProgress): void {
  watchEconomyRefreshAll();
  if (progress.running) {
    setState({
      running: true,
      label: progress.step ? economyRefreshAllLabel(progress.step) : (state.running && state.label ? state.label : economyRefreshAllLabel(null)),
      error: null,
      finishedAt: state.finishedAt,
    });
    ensurePoll();
    return;
  }
  if (state.running && !inflight) finish(state.error);
}

export function startEconomyRefreshAll(league: string): Promise<void> {
  if (inflight) return inflight;
  watchEconomyRefreshAll();
  stopPoll();
  setState({
    running: true,
    label: economyRefreshAllLabel(null),
    error: null,
    finishedAt: state.finishedAt,
  });
  inflight = (async () => {
    try {
      await bridge().refreshAllEconomy(league);
      finish(null);
    } catch (reason: unknown) {
      const error = reason instanceof Error ? reason.message : "The prices could not be loaded.";
      finish(error);
      throw reason;
    }
  })();
  return inflight;
}

/** Test-only: drop listeners and in-flight state between cases. */
export function resetEconomyRefreshAllForTests(): void {
  stopPoll();
  stopWatching?.();
  stopWatching = null;
  watching = false;
  inflight = null;
  state = idle;
  listeners.clear();
}
