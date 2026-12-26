import assert from "node:assert/strict";
import test from "node:test";
import { preferredVariantId } from "./guides.js";
import { parseMobalyticsDocument } from "./mobalytics.js";

const url = "https://mobalytics.gg/poe-2/builds/grenades?weaponSet=set1&ws-abc=activeVariantId%2C4";

test("the link's variant id is read back", () => {
  assert.equal(preferredVariantId(url), "4");
  assert.equal(preferredVariantId("https://mobalytics.gg/poe-2/builds/grenades"), null);
});

test("a build document becomes gear, gems, passives, and quests", () => {
  const guide = parseMobalyticsDocument(
    {
      updatedAt: "2026-11-24T06:02:59Z",
      author: { name: "DEADRABB1T", user: { displayName: "DEADRABB1T" } },
      tags: { data: [{ groupSlug: "class", name: "Mercenary" }, { groupSlug: "ascendancy", name: "Gemling Legionnaire" }] },
      data: {
        name: "Grenades",
        buildVariants: {
          values: [
            {
              id: "4",
              equipment: {
                mainHand: {
                  set1: {
                    commonItem: {
                      name: "Trarthan Cannon",
                      iconURL: "https://cdn.example/cannon.webp",
                      isUnique: false,
                      explicitDescriptions: [{ description: "+3 to Level of all Projectile Skills" }],
                      stats: [{ name: "Weapon Speed", value: "1.4" }],
                    },
                    runes: [{ slug: "greater-storm-rune" }],
                  },
                  set2: null,
                  set3: {
                    commonItem: {
                      name: "Splinterheart",
                      iconURL: "https://cdn.example/bow.webp",
                      isUnique: true,
                      explicitDescriptions: [],
                      stats: [],
                    },
                  },
                },
                priorityList: [{ name: "Trarthan Cannon", isExcluded: false }],
              },
              skillGems: {
                gemRequirements: { str: 35, dex: 60, int: 25 },
                gems: [
                  {
                    activeSkill: { name: "Explosive Grenade", iconURL: "https://cdn.example/grenade.webp" },
                    subSkills: [{ gemSlug: "multishot-ii", iconURL: "https://cdn.example/multi.webp" }],
                  },
                ],
              },
              passiveTree: {
                mainTree: {
                  selectedSlugs: ["a", "b"],
                  priorityList: [{ name: "Remorseless", type: "NOTABLE", iconURL: "https://cdn.example/node.webp" }],
                },
                ascendancyTree: {
                  selectedSlugs: ["c"],
                  priorityList: [{ name: "Advanced Thaumaturgy", type: "ASCENDANCY_LARGE" }],
                },
                set3Tree: { selectedSlugs: ["d"] },
              },
              atlasTree: {
                mainTree: { selectedSlugs: ["atlas-a"] },
                keystoneNodes: [{ nodeSlug: "node-54341", nodeName: "Blood on the Stones", selectionName: "Blood on the Stones: Bosses", selectionDescription: "Summoning Circle Bosses are Powerful" }],
                masters: [{ name: "Jado" }],
              },
            },
          ],
        },
        questRewards: {
          quests: [
            {
              quest: { act: "Act 1", area: "Clearfell", name: "Beira of the Rotten Pack" },
              reward: { bakedDescription: "+10% to Cold Resistance" },
            },
          ],
        },
      },
      content: [
        {
          id: "overview",
          __typename: "NgfDocumentCmWidgetRichTextSimplifiedV2",
          data: {
            title: "Build Overview",
            simplifiedContent: {
              value: {
                root: {
                  type: "root",
                  children: [
                    { type: "heading", children: [{ type: "link", url: "https://youtu.be/example", children: [{ type: "text", text: "Build Video" }] }] },
                    { type: "paragraph", children: [{ type: "text", text: "Grenades from level 1." }] },
                    {
                      type: "paragraph",
                      children: [
                        { type: "text", text: "Main skills are " },
                        { type: "mention", data: { name: "Explosive Grenade" } },
                        { type: "text", text: " and " },
                        { type: "mention", data: { slug: "flash-grenade" } },
                        { type: "text", text: "." },
                      ],
                    },
                  ],
                },
              },
            },
          },
        },
        {
          id: "sw",
          __typename: "NgfDocumentCmWidgetStrengthsAndWeaknessesV1",
          data: {
            strengths: { value: { root: { type: "root", children: [{ type: "listitem", children: [{ type: "text", text: "Fast" }] }] } } },
            weaknesses: { value: { root: { type: "root", children: [{ type: "listitem", children: [{ type: "text", text: "Visual clutter" }] }] } } },
          },
        },
        {
          id: "variants",
          __typename: "NgfDocumentCmWidgetContentVariantsV1",
          data: { childrenVariants: [{ id: "4", title: "Early Endgame", childrenIds: ["gear", "gems", "tree", "atlas"] }] },
        },
        {
          id: "gear",
          __typename: "Poe2DocumentUgWidgetEquipmentV1",
          data: { descriptionPoeEquipment: { value: { root: { type: "root", children: [{ type: "listitem", children: [{ type: "text", text: "Crossbow: projectile levels" }] }] } } } },
        },
        { id: "gems", __typename: "Poe2DocumentUgWidgetSkillGemsV1", data: {} },
        { id: "atlas", __typename: "Poe2DocumentUgWidgetAtlasTreeV1", data: { descriptionPoe2AtlasTree: { value: { root: { type: "root", children: [{ type: "paragraph", children: [{ type: "text", text: "Take the breach nodes first." }] }] } } } } },
        {
          id: "tree",
          __typename: "Poe2DocumentUgWidgetPassiveTreeV1",
          data: { descriptionPoe2PassiveTree: { value: { root: { type: "root", children: [{ type: "paragraph", children: [{ type: "text", text: "Put the rest into Strength." }] }] } } } },
        },
      ],
    },
    url,
    "2026-12-02T00:00:00Z",
  );
  assert.ok(guide);
  assert.equal(guide?.title, "Grenades");
  assert.equal(guide?.className, "Mercenary");
  assert.equal(guide?.ascendancy, "Gemling Legionnaire");
  assert.equal(guide?.overview[0]?.text, "Build Video");
  assert.equal(guide?.overview[0]?.href, "https://youtu.be/example");
  assert.equal(guide?.overview[1]?.text, "Grenades from level 1.");
  assert.equal(guide?.overview[2]?.text, "Main skills are Explosive Grenade and Flash Grenade.");
  assert.deepEqual(guide?.strengths, ["Fast"]);
  assert.deepEqual(guide?.weaknesses, ["Visual clutter"]);
  assert.equal(guide?.variants[0]?.title, "Early Endgame");
  assert.equal(guide?.variants[0]?.gear[0]?.name, "Trarthan Cannon");
  assert.equal(guide?.variants[0]?.gear[0]?.runes[0], "Greater Storm Rune");
  assert.equal(guide?.variants[0]?.gear.some((piece) => piece.set === "set3" && piece.name === "Splinterheart"), true);
  assert.equal(guide?.variants[0]?.trees.some((entry) => entry.label === "Weapon set 3"), true);
  assert.equal(guide?.variants[0]?.atlas?.trees[0]?.ids[0], "atlas-a");
  assert.deepEqual(guide?.variants[0]?.atlas?.keystones, ["Blood on the Stones"]);
  assert.deepEqual(guide?.variants[0]?.atlas?.choices, [{ id: "54341", name: "Blood on the Stones", option: "Blood on the Stones: Bosses", detail: "Summoning Circle Bosses are Powerful" }]);
  assert.equal(guide?.variants[0]?.atlasNotes[0]?.text, "Take the breach nodes first.");
  assert.equal(guide?.variants[0]?.skills[0]?.supports[0]?.name, "Multishot II");
  assert.equal(guide?.variants[0]?.trees[0]?.tree.allocated, 2);
  assert.deepEqual(guide?.variants[0]?.trees[0]?.tree.ids, ["a", "b"]);
  assert.deepEqual(guide?.variants[0]?.trees.find((entry) => entry.label === "Ascendancy")?.tree.ids, ["c"]);
  assert.deepEqual(guide?.variants[0]?.trees[0]?.tree.nodes[0]?.lines, []);
  assert.equal(guide?.variants[0]?.trees.find((entry) => entry.label === "Ascendancy")?.label, "Ascendancy");
  assert.equal(guide?.quests[0]?.reward, "+10% to Cold Resistance");
});
