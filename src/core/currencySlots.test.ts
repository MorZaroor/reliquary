import assert from "node:assert/strict";
import test from "node:test";
import { placeSpecialItems, specialSlotKey } from "./currencySlots.js";
import type { ItemSnapshot } from "./types.js";

function item(partial: Partial<ItemSnapshot> & Pick<ItemSnapshot, "instanceId" | "name" | "x">): ItemSnapshot {
  return {
    priceKey: "",
    tabId: "tab-0",
    tabName: "Currency",
    tabPath: [],
    y: 0,
    w: 1,
    h: 1,
    baseType: partial.name,
    rarity: "Normal",
    itemClass: "Currency",
    ilvl: 0,
    stackSize: 1,
    identified: true,
    corrupted: false,
    implicits: [],
    lines: [],
    icon: "",
    ...partial,
  };
}

test("currency spare stacks land in the bottom 2x7 by scan index", () => {
  const slots = [
    { x: 0, y: 0, name: "Orb of Transmutation" },
    { x: 117, y: 630, name: "" },
    { x: 198, y: 630, name: "" },
  ];
  const placed = placeSpecialItems("currency", slots, [
    item({ instanceId: "a", name: "Orb of Transmutation", x: 0 }),
    item({ instanceId: "b", name: "Verisium", x: 27 }),
    item({ instanceId: "c", name: "Omen of Resurgence", x: 28 }),
  ]);
  assert.equal(placed.bySlot.get(specialSlotKey(slots[0]))?.name, "Orb of Transmutation");
  assert.equal(placed.bySlot.get(specialSlotKey(slots[1]))?.name, "Verisium");
  assert.equal(placed.bySlot.get(specialSlotKey(slots[2]))?.name, "Omen of Resurgence");
  assert.equal(placed.unplaced.length, 0);
});
