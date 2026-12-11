import assert from "node:assert/strict";
import test from "node:test";
import { economyIcon } from "./economy.js";
import { buildEconomyItemInfo, cleanItemText } from "./economyItems.js";

test("item art is loaded from the game CDN", () => {
  assert.equal(economyIcon("/gen/image/divine.png"), "https://web.poecdn.com/gen/image/divine.png");
  assert.equal(
    economyIcon("https://poe.ninja/gen/image/divine.png"),
    "https://web.poecdn.com/gen/image/divine.png",
  );
  assert.equal(economyIcon("not-a-url"), null);
});

test("hover text keeps the in-game description, gem line, and rune bonuses", () => {
  assert.equal(cleanItemText("a [ItemRarity|Rare] item"), "a Rare item");
  const info = buildEconomyItemInfo({
    "Metadata/Items/Currency/CurrencyModValues": {
      name: "Divine Orb",
      release_state: "released",
      item_class: "StackableCurrency",
      visual_identity: { id: "CurrencyModValues" },
      properties: {
        description: "Randomises the numeric values of modifiers on an item",
        directions: "Right click this item then left click an item to apply it.",
        stack_size: 10,
      },
    },
    "Metadata/Items/MapFragments/TrialmasterKey1": {
      name: "Cowardly Fate",
      release_state: "released",
      item_class: "MapFragment",
      visual_identity: { id: "TrialmasterKey1" },
      implicits: [],
      properties: { directions: "Can be placed in the door at the end of the Trial of Chaos.", stack_size: 1 },
    },
    "Metadata/Items/MapFragments/VaultKey": {
      name: "Zarokh's Reliquary Key: Temporalis",
      release_state: "released",
      item_class: "VaultKey",
      implicits: ["VaultKeyReliquarySetSanctumRelic6"],
      properties: {},
    },
    "Metadata/Items/SoulCores/RuneCold": {
      name: "Glacial Rune",
      release_state: "released",
      item_class: "SoulCore",
      properties: { description: "", stack_size: 10 },
    },
    "Metadata/Items/Gems/SupportGemAhnsCitadel": {
      name: "Ahn's Citadel",
      release_state: "released",
      item_class: "Support Skill Gem",
      properties: {},
    },
  }, {
    "Metadata/Items/Gems/SupportGemAhnsCitadel": {
      base_item: { display_name: "Ahn's Citadel" },
      support_text: "Supports skills that create walls.",
    },
  }, {
    "Metadata/Items/SoulCores/RuneCold": {
      categories: {
        Armour: { stat_text: ["+14% to [Resistances|Cold Resistance]"] },
        "Martial Weapon": { stat_text: ["Adds 6 to 10 [Cold|Cold] Damage"] },
      },
    },
  }, {
    TrialmasterKey1: "The ignoblest of choices.",
  }, {
    VaultKeyReliquarySetSanctumRelic6: { text: "Chest drops Temporalis" },
  });
  assert.equal(info["Divine Orb"]?.description, "Randomises the numeric values of modifiers on an item");
  assert.equal(info["Divine Orb"]?.stackSize, 10);
  assert.equal(info["Cowardly Fate"]?.flavour, "The ignoblest of choices.");
  assert.deepEqual(info["Zarokh's Reliquary Key: Temporalis"]?.implicits, ["Chest drops Temporalis"]);
  assert.equal(info["Ahn's Citadel"]?.support, "Supports skills that create walls.");
  assert.deepEqual(info["Glacial Rune"]?.effects, [
    { slot: "Armour", lines: ["+14% to Cold Resistance"] },
    { slot: "Martial Weapon", lines: ["Adds 6 to 10 Cold Damage"] },
  ]);
});
