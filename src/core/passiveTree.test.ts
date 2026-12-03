import assert from "node:assert/strict";
import test from "node:test";
import { ascendancyShift, cleanPassiveText, compilePassiveTree } from "./passiveTree.js";

test("passive markup becomes readable text", () => {
  assert.equal(cleanPassiveText("15% increased [Projectile] Damage"), "15% increased Projectile Damage");
  assert.equal(cleanPassiveText("+5 to [Strength|Strength] and [Dexterity|Dexterity]"), "+5 to Strength and Dexterity");
  assert.equal(cleanPassiveText("[Bow|Bow] [Attack|Attacks] have [CullingStrike|Culling Strike]"), "Bow Attacks have Culling Strike");
});

test("an ascendancy cluster is moved onto its class", () => {
  const shift = ascendancyShift({ x: 2, y: 1470 }, { ox: 0, oy: -1332 }, { x: -22000, y: -3000 });
  assert.equal(Math.round(shift.dx), 22002);
  assert.equal(Math.round(shift.dy), 3138);
});

test("the export becomes nodes, curved links, and the class that owns an ascendancy", () => {
  const tree = compilePassiveTree({
    nodes: {
      "1": { name: "MERCENARY", x: 0, y: 100, classStartIndex: [0], icon: "start.png", stats: [] },
      "2": { name: "Remorseless", x: 40, y: 80, isNotable: true, stats: ["15% increased [Projectile] Damage"], icon: "remorseless.png", out: ["1"] },
      "3": { name: "Gemling", x: -500, y: -500, isAscendancyStart: true, ascendancyId: "Mercenary3", stats: [] },
    },
    edges: [
      { from: 2, to: 1, orbitX: 10, orbitY: 90 },
      { from: "root", to: 1 },
    ],
    classes: [{ name: "Mercenary", ascendancies: [{ id: "Mercenary3", name: "Gemling Legionnaire", offsetX: 0, offsetY: -20 }] }],
  }, {
    frames: { "notableActive:remorseless.png": { frame: { x: 1, y: 2, w: 34, h: 34 } } },
  });
  assert.equal(tree.nodes.length, 3);
  assert.equal(tree.nodes.find((node) => node.id === "2")?.stats[0], "15% increased Projectile Damage");
  assert.equal(tree.edges.length, 1);
  assert.equal(tree.edges[0]?.cx, 10);
  assert.equal(tree.classes[0]?.start, "1");
  assert.equal(tree.classes[0]?.ascendancies[0]?.start, "3");
  assert.equal(tree.sprites["notableActive:remorseless.png"]?.w, 34);
});
