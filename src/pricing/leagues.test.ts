import assert from "node:assert/strict";
import test from "node:test";
import { tradeLeagueNames } from "./leagues.js";

test("trade2 league payload keeps the site order", () => {
  const names = tradeLeagueNames({
    result: [
      { id: "Forbidden Rites", realm: "poe2", text: "Forbidden Rites" },
      { id: "HC Forbidden Rites", realm: "poe2", text: "HC Forbidden Rites" },
      { id: "Standard", realm: "poe2", text: "Standard" },
    ],
  });
  assert.deepEqual(names, ["Forbidden Rites", "HC Forbidden Rites", "Standard"]);
});
