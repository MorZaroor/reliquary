import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { LeagueVault } from "../app/createApp.js";
import { emptyVault } from "../app/createApp.js";
import type { PriceQuote, Settings, StashSnapshot } from "../core/types.js";
import { DEFAULT_SETTINGS } from "../core/types.js";

const require = sqlRequire();

function sqlRequire(): NodeRequire {
  const here = __dirname;
  const candidates = [process.cwd(), here, path.join(here, ".."), path.join(here, "../..")];
  for (const dir of candidates) {
    try {
      const local = createRequire(path.join(dir, "package.json"));
      local.resolve("sql.js/dist/sql-wasm.wasm");
      return local;
    } catch {
      // The next candidate is the project root, or the packaged app folder.
    }
  }
  throw new Error("sql.js is missing from this Reliquary install.");
}

interface Statement {
  bind(values: unknown[]): boolean;
  step(): boolean;
  getAsObject(): Record<string, unknown>;
  free(): void;
}

interface SqlDatabase {
  run(sql: string, params?: unknown[]): void;
  prepare(sql: string): Statement;
  export(): Uint8Array;
  close(): void;
}

type SqlJs = {
  Database: new (data?: Uint8Array) => SqlDatabase;
};

export function leagueSlug(league: string): string {
  const slug = league.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return slug || "league";
}

export class VaultFiles {
  constructor(private readonly root: string) {}

  async init(): Promise<void> {
    mkdirSync(path.join(this.root, "leagues"), { recursive: true });
  }

  settingsPath(): string {
    return path.join(this.root, "settings.json");
  }

  databasePath(league: string, separate: boolean): string {
    if (!separate) return path.join(this.root, "vault.sqlite");
    return path.join(this.root, "leagues", `${leagueSlug(league)}.sqlite`);
  }

  readSettings(): Settings {
    const file = this.settingsPath();
    if (!existsSync(file)) return structuredClone(DEFAULT_SETTINGS);
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<Settings>;
    return {
      ...structuredClone(DEFAULT_SETTINGS),
      ...parsed,
      hotkeys: { ...DEFAULT_SETTINGS.hotkeys, ...parsed.hotkeys },
      inventoryIgnoredCells: Array.isArray(parsed.inventoryIgnoredCells) ? parsed.inventoryIgnoredCells.filter((cell) => typeof cell === "string") : [],
      priceCurrency: parsed.priceCurrency === "exalted" || parsed.priceCurrency === "chaos" ? parsed.priceCurrency : "divine",
    };
  }

  writeSettings(settings: Settings): void {
    mkdirSync(this.root, { recursive: true });
    writeFileSync(this.settingsPath(), JSON.stringify(settings, null, 2));
  }

  async load(league: string, separate: boolean): Promise<LeagueVault> {
    const file = this.databasePath(league, separate);
    if (separate && !existsSync(file)) {
      const shared = this.databasePath(league, false);
      if (existsSync(shared)) return this.load(league, false);
    }
    if (!existsSync(file)) return emptyVault();
    const db = await openDatabase(readFileSync(file));
    try {
      ensureSchema(db);
      const snapshotRow = one(db, "SELECT body FROM vault WHERE league = ?", [league]);
      const priceRows = all(db, "SELECT price_key, body FROM prices WHERE league = ?", [league]);
      const snapshot = snapshotRow ? (JSON.parse(String(snapshotRow.body)) as StashSnapshot | null) : null;
      const prices: Record<string, PriceQuote> = {};
      const uniquePrices: Record<string, PriceQuote> = {};
      const trialPrices: Record<string, PriceQuote> = {};
      for (const row of priceRows) {
        const key = String(row.price_key);
        const quote = JSON.parse(String(row.body)) as PriceQuote;
        if (key.startsWith("unique:")) uniquePrices[key.slice("unique:".length)] = quote;
        else if (key.startsWith("trial:")) trialPrices[key.slice("trial:".length)] = quote;
        else prices[key] = quote;
      }
      return { snapshot, prices, uniquePrices, trialPrices };
    } finally {
      db.close();
    }
  }

  async save(league: string, separate: boolean, vault: LeagueVault): Promise<void> {
    await this.init();
    const file = this.databasePath(league, separate);
    const db = existsSync(file) ? await openDatabase(readFileSync(file)) : await openDatabase();
    try {
      ensureSchema(db);
      db.run("INSERT OR REPLACE INTO vault (league, captured_at, body) VALUES (?, ?, ?)", [
        league,
        vault.snapshot?.capturedAt ?? new Date().toISOString(),
        JSON.stringify(vault.snapshot),
      ]);
      for (const [priceKey, quote] of Object.entries(vault.prices)) {
        db.run("INSERT OR REPLACE INTO prices (league, price_key, body) VALUES (?, ?, ?)", [
          league,
          priceKey,
          JSON.stringify(quote),
        ]);
      }
      for (const [priceKey, quote] of Object.entries(vault.uniquePrices ?? {})) {
        db.run("INSERT OR REPLACE INTO prices (league, price_key, body) VALUES (?, ?, ?)", [
          league,
          `unique:${priceKey}`,
          JSON.stringify(quote),
        ]);
      }
      for (const [priceKey, quote] of Object.entries(vault.trialPrices ?? {})) {
        db.run("INSERT OR REPLACE INTO prices (league, price_key, body) VALUES (?, ?, ?)", [
          league,
          `trial:${priceKey}`,
          JSON.stringify(quote),
        ]);
      }
      writeFileSync(file, Buffer.from(db.export()));
    } finally {
      db.close();
    }
  }
}

function ensureSchema(db: SqlDatabase): void {
  db.run("CREATE TABLE IF NOT EXISTS vault (league TEXT PRIMARY KEY, captured_at TEXT NOT NULL, body TEXT NOT NULL)");
  db.run(
    "CREATE TABLE IF NOT EXISTS prices (league TEXT NOT NULL, price_key TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (league, price_key))",
  );
}

async function openDatabase(bytes?: Uint8Array): Promise<SqlDatabase> {
  const initSqlJs = require("sql.js") as (config?: { locateFile?: (file: string) => string }) => Promise<SqlJs>;
  const wasm = require.resolve("sql.js/dist/sql-wasm.wasm");
  const SQL = await initSqlJs({ locateFile: () => wasm });
  return bytes ? new SQL.Database(bytes) : new SQL.Database();
}

function one(db: SqlDatabase, sql: string, params: unknown[]): Record<string, unknown> | null {
  const statement = db.prepare(sql);
  try {
    statement.bind(params);
    if (!statement.step()) return null;
    return statement.getAsObject();
  } finally {
    statement.free();
  }
}

function all(db: SqlDatabase, sql: string, params: unknown[]): Record<string, unknown>[] {
  const statement = db.prepare(sql);
  const rows: Record<string, unknown>[] = [];
  try {
    statement.bind(params);
    while (statement.step()) rows.push(statement.getAsObject());
    return rows;
  } finally {
    statement.free();
  }
}
