import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const dir = mkdtempSync(path.join(tmpdir(), "reliquary-"));
const { VaultFiles } = await import(pathToFileURL(path.resolve("src/store/sqlite.ts")).href);
const files = new VaultFiles(dir);
await files.save("Standard", true, {
  snapshot: { id: "s", league: "Standard", capturedAt: "t", tabs: [], items: [] },
  prices: {
    abc: {
      priceKey: "abc",
      source: "fixture",
      strategy: "ninja",
      amount: 1,
      currency: "chaos",
      unitAmount: 1,
      divine: null,
      exalted: null,
      chaos: 1,
      confidence: "high",
      listingCount: 1,
      linesUsed: [],
      linesSkipped: [],
      pricedAt: "t",
    },
  },
});
const loaded = await files.load("Standard", true);
if (loaded.snapshot?.id !== "s" || !loaded.prices.abc) {
  console.error("sqlite smoke failed", loaded);
  process.exit(1);
}
console.log("sqlite ok", dir);
