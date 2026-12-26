import assert from "node:assert/strict";
import test from "node:test";
import { attachAtlasChoices, chosenAtlasChoice, compileAtlasTree } from "./atlasTree.js";

test("atlas nodes sit on their group orbit and keep guide hash ids", () => {
  const tree = compileAtlasTree({
    roots: [10],
    orbit_radii: [0, 100],
    skills_per_orbit: [1, 4],
    passives: {
      "10": { name: "Start", is_atlas_root: true, stat_text: [] },
      "11": { name: "Damage", is_notable: true, stat_text: ["10% increased [Damage|Damage]"], atlas_subtree: { id: "Breach" } },
    },
    groups: [
      {
        x: 0,
        y: 0,
        passives: [
          { hash: 10, radius: 0, position_clockwise: 0, connections: [11] },
          { hash: 11, radius: 1, position_clockwise: 0, connections: [10] },
        ],
      },
    ],
  });
  const start = tree.nodes.find((node) => node.id === "10");
  const notable = tree.nodes.find((node) => node.id === "11");
  assert.equal(start?.kind, "start");
  assert.equal(notable?.kind, "notable");
  assert.equal(notable?.subtree, "Breach");
  assert.deepEqual(notable?.stats, ["10% increased Damage"]);
  assert.ok(notable && Math.abs(notable.x) < 1e-6 && Math.abs(notable.y + 100) < 1e-6);
  assert.equal(tree.edges.length, 1);
  assert.deepEqual(notable?.choices, []);
});

test("choice nodes keep each option and the guide's picked effect", () => {
  const tree = compileAtlasTree({
    roots: [10],
    orbit_radii: [0],
    skills_per_orbit: [1],
    passives: {
      "10": { name: "Blood on the Stones", is_keystone: true, stat_text: ["Summoning Circles summon packs or a more powerful Boss"] },
    },
    groups: [{ x: 0, y: 0, passives: [{ hash: 10, radius: 0, position_clockwise: 0, connections: [] }] }],
  });
  attachAtlasChoices(tree, {
    nodes: {
      "10": {
        variantEffects: [
          { effect: 37893, stats: ["Summoning Circle Bosses are Powerful"] },
          { effect: 59326, stats: ["Summoning Circle Runes are guarded by <span class='mod-value'>2</span> Packs of Random Monsters"] },
        ],
      },
    },
  });
  const node = tree.nodes[0];
  assert.equal(node?.choices.length, 2);
  assert.deepEqual(node?.choices[1]?.lines, ["Summoning Circle Runes are guarded by 2 Packs of Random Monsters"]);
  assert.equal(chosenAtlasChoice(node!, "Summoning Circle Bosses are Powerful", "Blood on the Stones: Bosses")?.id, "37893");
});
