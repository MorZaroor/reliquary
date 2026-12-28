import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { ECONOMY_CATEGORIES } from "../core/economy.js";
import { ECONOMY_REFRESH_BACKOFF_MS, ECONOMY_REFRESH_GAP_MS, readEconomyRefreshProgress, readSavedEconomy, refreshAllSavedEconomy, refreshSavedEconomy } from "./economyStore.js";

test("refresh saves a category and the next open reads it back", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "reliquary-economy-"));
  const fetchImpl = (async () => new Response(JSON.stringify({
    core: { rates: { chaos: 8 } },
    items: [{ id: "omen", name: "Omen of Fortune", image: "/gen/image/omen.png" }],
    lines: [{ id: "omen", primaryValue: 0.25, volumePrimaryValue: 3, sparkline: { totalChange: 1 } }],
  }))) as typeof fetch;
  const saved = await refreshSavedEconomy(root, "Forbidden Rites", "Ritual", fetchImpl);
  assert.equal(saved.items[0]?.name, "Omen of Fortune");
  assert.equal(saved.items[0]?.chaos, 2);
  const loaded = await readSavedEconomy(root, "Forbidden Rites", "Ritual");
  assert.equal(loaded?.items[0]?.divine, 0.25);
  const raw = await readFile(path.join(root, "economy", "forbidden-rites", "Ritual.json"), "utf8");
  assert.equal(JSON.parse(raw).category, "Ritual");
  assert.equal(await readSavedEconomy(root, "Standard", "Ritual"), null);
});

test("reading an older Currency snapshot saves the missing exalted rate", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "reliquary-economy-"));
  const dir = path.join(root, "economy", "conquerors-of-wraeclast");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "Currency.json"), JSON.stringify({
    league: "Conquerors of Wraeclast",
    category: "Currency",
    fetchedAt: "2026-12-20T00:00:00.000Z",
    currencies: {},
    items: [{
      id: "exalted",
      name: "Exalted Orb",
      icon: null,
      divine: 0.002826,
      chaos: 0.056,
      volume: 1,
      change: null,
      trend: [],
      pair: null,
      pairRate: null,
    }],
  }));
  const loaded = await readSavedEconomy(root, "Conquerors of Wraeclast", "Currency");
  assert.ok(loaded?.rates?.exalted);
  const raw = JSON.parse(await readFile(path.join(dir, "Currency.json"), "utf8")) as { rates?: { exalted?: number } };
  assert.equal(raw.rates?.exalted, loaded?.rates?.exalted);
});

test("a full refresh asks for one category at a time and waits between them", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "reliquary-economy-"));
  let active = 0;
  let peak = 0;
  const seen: string[] = [];
  const gaps: number[] = [];
  const fetchImpl = (async (input: Parameters<typeof fetch>[0]) => {
    active += 1;
    peak = Math.max(peak, active);
    const type = new URL(String(input)).searchParams.get("type") ?? "";
    seen.push(type);
    const body = {
      items: [{ id: type, name: type }],
      lines: [{ id: type, primaryValue: 1 }],
    };
    const response = type === "Fragments" && seen.filter((id) => id === "Fragments").length === 1
      ? new Response("slow down", { status: 429 })
      : new Response(JSON.stringify(body));
    active -= 1;
    return response;
  }) as typeof fetch;
  const saved = await refreshAllSavedEconomy(root, "Forbidden Rites", {
    fetchImpl,
    pause: async (ms) => {
      gaps.push(ms);
    },
  });
  assert.ok(saved >= ECONOMY_CATEGORIES.length);
  assert.equal(peak, 1);
  assert.equal(seen[0], "Currency");
  assert.equal(seen.includes("Fragments"), true);
  assert.equal(seen.includes("Forgemarks"), true);
  assert.equal(gaps.includes(ECONOMY_REFRESH_GAP_MS), true);
  assert.equal(gaps.filter((ms) => ms === ECONOMY_REFRESH_BACKOFF_MS).length, 1);
  const fragments = await readSavedEconomy(root, "Forbidden Rites", "Fragments");
  assert.equal(fragments?.items[0]?.name, "Fragments");
  const currency = await readSavedEconomy(root, "Forbidden Rites", "Currency");
  assert.equal(currency?.items[0]?.divine, 1);
});

test("a full refresh keeps its current category until it finishes", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "reliquary-economy-"));
  let release: (() => void) | undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered: (() => void) | undefined;
  const sawCurrency = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let hangCurrency = false;
  const fetchImpl = (async (input: Parameters<typeof fetch>[0]) => {
    const type = new URL(String(input)).searchParams.get("type") ?? "";
    if (hangCurrency && type === "Currency") {
      entered?.();
      await held;
    }
    return new Response(JSON.stringify({
      items: [{ id: type, name: type }],
      lines: [{ id: type, primaryValue: 1 }],
    }));
  }) as typeof fetch;
  const refresh = refreshAllSavedEconomy(root, "Forbidden Rites", {
    fetchImpl,
    pause: async () => undefined,
    onStep: (step) => {
      if (step.category === "Currency" && !step.snapshot) hangCurrency = true;
    },
  });
  await sawCurrency;
  const mid = readEconomyRefreshProgress();
  assert.equal(mid.running, true);
  assert.equal(mid.step?.category, "Currency");
  assert.equal(mid.step?.label, "Currency");
  await assert.rejects(() => refreshAllSavedEconomy(root, "Forbidden Rites", { fetchImpl, pause: async () => undefined }), /already running/);
  release?.();
  await refresh;
  assert.deepEqual(readEconomyRefreshProgress(), { running: false, step: null });
});
