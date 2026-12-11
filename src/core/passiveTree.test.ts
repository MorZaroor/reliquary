import assert from "node:assert/strict";
import test from "node:test";
import { ascendancyPlacement, backdropFrameKey, classDiscRadius, classesAtStart, cleanPassiveText, compilePassiveTree, ringRotation, samePassiveName } from "./passiveTree.js";

test("passive markup becomes readable text", () => {
  assert.equal(cleanPassiveText("15% increased [Projectile] Damage"), "15% increased Projectile Damage");
  assert.equal(cleanPassiveText("+5 to [Strength|Strength] and [Dexterity|Dexterity]"), "+5 to Strength and Dexterity");
  assert.equal(cleanPassiveText("[Bow|Bow] [Attack|Attacks] have [CullingStrike|Culling Strike]"), "Bow Attacks have Culling Strike");
});

test("a guide ascendancy name matches the tree's spelling", () => {
  assert.equal(samePassiveName("Master-at-Arms", "Master at Arms"), true);
  assert.equal(samePassiveName("Duelist", "duelist"), true);
  assert.equal(samePassiveName("Knight", "Titan"), false);
});

test("a shared class start keeps every class that uses it", () => {
  const classes = [
    { name: "Duelist", start: "a", ascendancies: [] },
    { name: "Mercenary", start: "a", ascendancies: [] },
    { name: "Witch", start: "b", ascendancies: [] },
  ];
  assert.deepEqual(classesAtStart(classes, "a"), ["Duelist", "Mercenary"]);
  assert.deepEqual(classesAtStart(classes, "b"), ["Witch"]);
});

test("the ascendancy portrait is the frame after the class portrait", () => {
  assert.equal(backdropFrameKey("Duelist", ["Master at Arms", "Knight"], "Master-at-Arms"), "classDuelist:Class1");
  assert.equal(backdropFrameKey("Duelist", ["Master at Arms", "Knight"], ""), "classDuelist:Class0");
  assert.equal(classDiscRadius([{ x: 3, y: 4 }]), 5);
});

test("an ascendancy grows from its class until it fills the disc", () => {
  const placed = ascendancyPlacement(
    { ox: 0, oy: -900 },
    { x: 5000, y: 8000 },
    [{ x: 5000, y: 8000 }, { x: 4300, y: 7400 }],
    1000,
  );
  assert.ok(Math.abs(5000 * placed.scale + placed.dx) < 1e-6);
  assert.ok(Math.abs(8000 * placed.scale + placed.dy - 900) < 1e-6);
  const radius = Math.hypot(4300 * placed.scale + placed.dx, 7400 * placed.scale + placed.dy);
  assert.ok(Math.abs(radius - 940) < 0.5, String(radius));
  const alone = ascendancyPlacement({ ox: 0, oy: -100 }, { x: 4, y: 5 }, [{ x: 4, y: 5 }], 1000);
  assert.equal(alone.scale, 1);
  assert.equal(alone.dx, -4);
  assert.equal(alone.dy, 95);
});

test("the ring glow turns from the Witch toward the selected class", () => {
  assert.ok(Math.abs(ringRotation({ x: 0, y: 100 }, { x: 0, y: -100 }) - Math.PI) < 1e-9);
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

test("the current export arcs around a group and hides a choice link", () => {
  const tree = compilePassiveTree({
    groups: { "1": { x: 4, y: 4 }, "9": { x: 3, y: 7 } },
    nodes: {
      "1": { x: 0, y: 0, group: 1, orbit: 0, out: ["2"] },
      "2": { x: 10, y: 0, group: 1, orbit: 2, connections: [{ to: "3", orbitX: 5, orbitY: 6 }], out: ["3"] },
      "3": { x: 0, y: 10, group: 1, orbit: 4 },
      "4": { x: 30, y: 30, hideConnection: true },
      "5": { x: 0, y: 0, out: ["4"] },
      "7": { x: 1, y: 0, group: 9, orbit: 2, out: ["8"] },
      "8": { x: 0, y: 1, group: 9, orbit: 2 },
    },
  }, { frames: {} });
  const edge = (a: string, b: string) => tree.edges.find((entry) => (entry.a === a && entry.b === b) || (entry.a === b && entry.b === a));
  assert.deepEqual(edge("2", "3"), { a: "2", b: "3", cx: 5, cy: 6 });
  assert.equal(edge("1", "2")?.cx, null);
  assert.deepEqual(edge("7", "8"), { a: "7", b: "8", cx: 3, cy: 7 });
  assert.equal(edge("5", "4"), undefined);
});
