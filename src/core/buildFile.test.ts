import assert from "node:assert/strict";
import test from "node:test";
import { buildFileName, prepareBuildFile } from "./buildFile.js";

test("a build file name drops characters the game folder cannot use", () => {
  assert.equal(buildFileName('Early Endgame: Grenades?'), "Early Endgame Grenades.build");
  assert.equal(buildFileName("   "), "Reliquary build.build");
});

test("a site export keeps its name and gains the guide link", () => {
  const file = prepareBuildFile(
    JSON.stringify({ name: "Early Endgame", passives: [{ id: "projectiles18" }] }),
    { name: "Fallback", author: "DEADRABB1T", link: "https://mobalytics.gg/poe-2/builds/grenades" },
  );
  const parsed = JSON.parse(file.json) as { name: string; author: string; link: string };
  assert.equal(file.name, "Early Endgame");
  assert.equal(parsed.author, "DEADRABB1T");
  assert.equal(parsed.link, "https://mobalytics.gg/poe-2/builds/grenades");
});
