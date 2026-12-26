import type { GearPiece, GearSet, GuideAtlas, GuideAtlasTree, GuideDocument, GuideNode, GuideQuest, GuideSkill, GuideTree, GuideVariant, TextBlock } from "./guides.js";

const GEAR_SETS: GearSet[] = ["set1", "set2", "set3"];
const ATLAS_TREES: Array<[string, string]> = [
  ["mainTree", "Core atlas"],
  ["breachTree", "Breach"],
  ["expeditionTree", "Expedition"],
  ["deliriumTree", "Delirium"],
  ["ritualTree", "Ritual"],
  ["bossTree", "Boss"],
  ["pinnacleBossTree", "Pinnacle boss"],
  ["abyssalTree", "Abyss"],
  ["incursionTree", "Incursion"],
];

const SLOT_LABELS: Record<string, string> = {
  mainHand: "Weapon",
  offHand: "Off hand",
  helmet: "Helmet",
  body: "Body armour",
  gloves: "Gloves",
  boots: "Boots",
  amulet: "Amulet",
  leftRing: "Ring",
  rightRing: "Ring",
  extraRing: "Ring",
  belt: "Belt",
  flask1: "Flask",
  flask2: "Flask",
  charm1: "Charm",
  charm2: "Charm",
  charm3: "Charm",
};

const SLOT_ORDER = [
  "mainHand",
  "offHand",
  "helmet",
  "body",
  "gloves",
  "boots",
  "amulet",
  "leftRing",
  "rightRing",
  "extraRing",
  "belt",
  "flask1",
  "flask2",
  "charm1",
  "charm2",
  "charm3",
];

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function words(slug: string): string {
  return slug
    .split("-")
    .filter(Boolean)
    .map((part) => (/^(i|ii|iii|iv|v|vi)$/i.test(part) ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(" ");
}

function raw(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function labelOf(row: Record<string, unknown>): string {
  const data = record(row.data) ?? record(row.fields) ?? record(row.value);
  const slug = text(data?.slug) || text(row.slug);
  return (
    text(row.name) ||
    text(row.label) ||
    text(row.mentionName) ||
    text(row.displayName) ||
    text(data?.name) ||
    text(data?.label) ||
    text(data?.title) ||
    (slug ? words(slug) : "")
  );
}

function textOf(node: unknown): string {
  const row = record(node);
  if (!row) return "";
  if (row.type === "linebreak") return " ";
  if (row.type === "text") return raw(row.text);
  const children = list(row.children).map(textOf).join("");
  return children.trim() ? children : labelOf(row);
}

function linkOf(node: unknown): string | null {
  const row = record(node);
  if (!row) return null;
  if (row.type === "link") return text(row.url) || null;
  const links = list(row.children).map(linkOf).filter((href): href is string => href != null);
  return links.length === 1 ? links[0] : null;
}

function blocksFrom(node: unknown): TextBlock[] {
  const row = record(node);
  if (!row) return [];
  if (row.type === "root" || row.type === "list") return list(row.children).flatMap(blocksFrom);
  if (row.type === "listitem") {
    const line = textOf(row).replace(/\s+/g, " ").trim();
    return line ? [{ kind: "li", text: line }] : [];
  }
  if (row.type === "paragraph" || row.type === "heading") {
    const line = textOf(row).replace(/\s+/g, " ").trim();
    return line ? [{ kind: row.type === "heading" ? "h" : "p", text: line, href: linkOf(row) }] : [];
  }
  return list(row.children).flatMap(blocksFrom);
}

function lexicalBlocks(value: unknown): TextBlock[] {
  const row = record(value);
  if (!row) return [];
  return blocksFrom(row.root ?? row);
}

function linesOf(blocks: TextBlock[]): string[] {
  return blocks.filter((block) => block.kind === "li" && block.text).map((block) => block.text);
}

function contentById(content: unknown[]): Map<string, Record<string, unknown>> {
  const found = new Map<string, Record<string, unknown>>();
  for (const block of content) {
    const row = record(block);
    const id = text(row?.id);
    if (row && id) found.set(id, row);
  }
  return found;
}

function widgetNotes(block: Record<string, unknown> | undefined, field: string): TextBlock[] {
  const data = record(block?.data);
  return lexicalBlocks(record(data?.[field])?.value);
}

function pieceFrom(slot: string, set: GearPiece["set"], holder: Record<string, unknown> | null): GearPiece | null {
  const common = record(holder?.commonItem);
  const name = text(common?.name);
  if (!common || !name) return null;
  const mods = list(common.explicitDescriptions)
    .map((entry) => text(record(entry)?.description))
    .filter(Boolean);
  const stats = list(common.stats)
    .map((entry) => {
      const stat = record(entry);
      const label = text(stat?.name);
      const value = text(stat?.value);
      return label && value ? `${label}: ${value}` : "";
    })
    .filter(Boolean);
  const runes = list(holder?.runes)
    .map((entry) => words(text(record(entry)?.slug)))
    .filter(Boolean);
  const anointment = text(record(holder?.anointment)?.name) || text(holder?.anointment) || null;
  return {
    slot,
    set,
    name,
    icon: text(common.iconURL) || null,
    unique: common.isUnique === true,
    mods,
    stats,
    runes,
    anointment: anointment || null,
  };
}

function gearFrom(equipment: Record<string, unknown> | null): { pieces: GearPiece[]; priority: string[] } {
  if (!equipment) return { pieces: [], priority: [] };
  const pieces: GearPiece[] = [];
  for (const key of SLOT_ORDER) {
    const slot = record(equipment[key]);
    if (!slot) continue;
    const label = SLOT_LABELS[key] ?? key;
    if (GEAR_SETS.some((set) => slot[set])) {
      for (const set of GEAR_SETS) {
        const piece = pieceFrom(label, set, record(slot[set]));
        if (piece) pieces.push(piece);
      }
      continue;
    }
    const piece = pieceFrom(label, null, slot);
    if (piece) pieces.push(piece);
  }
  const priority = list(equipment.priorityList)
    .map((entry) => {
      const row = record(entry);
      if (row?.isExcluded === true) return "";
      return text(row?.name);
    })
    .filter(Boolean);
  return { pieces, priority };
}

function skillsFrom(gems: unknown): GuideSkill[] {
  return list(gems)
    .map((entry) => {
      const row = record(entry);
      const active = record(row?.activeSkill);
      const name = text(active?.name);
      if (!name) return null;
      const supports = list(row?.subSkills)
        .map((support) => {
          const item = record(support);
          const supportName = text(item?.name) || words(text(item?.gemSlug));
          return supportName ? { name: supportName, icon: text(item?.iconURL) || null } : null;
        })
        .filter((support): support is { name: string; icon: string | null } => support != null);
      return { name, icon: text(active?.iconURL) || text(active?.gemIconURL) || null, supports };
    })
    .filter((skill): skill is GuideSkill => skill != null);
}

function treeFrom(value: unknown): GuideTree {
  const row = record(value);
  const nodes = list(row?.priorityList)
    .map((entry) => {
      const node = record(entry);
      const name = text(node?.name);
      if (!name) return null;
      const kind = text(node?.type).toLowerCase().includes("ascend")
        ? "Ascendancy"
        : text(node?.type).toLowerCase().includes("keystone")
          ? "Keystone"
          : "Notable";
      return { name, kind, icon: text(node?.iconURL) || null, lines: [] as string[] };
    })
    .filter((node): node is GuideNode => node != null);
  const ids = list(row?.selectedSlugs).map((slug) => text(slug).replace(/^node-/, "")).filter(Boolean);
  return { nodes, allocated: ids.length, ids };
}

function atlasIds(value: unknown): string[] {
  return list(record(value)?.selectedSlugs).map((slug) => text(slug).replace(/^node-/, "")).filter(Boolean);
}

function atlasFrom(value: unknown): GuideAtlas | null {
  const row = record(value);
  if (!row) return null;
  const trees: GuideAtlasTree[] = [];
  for (const [key, label] of ATLAS_TREES) {
    const ids = atlasIds(row[key]);
    if (!ids.length) continue;
    trees.push({ label, ids, nodes: ids.map((id) => ({ name: id, kind: "Atlas", icon: null, lines: [] })) });
  }
  const choices = list(row.keystoneNodes).flatMap((entry) => {
    const node = record(entry);
    const name = text(node?.nodeName) || text(node?.name) || text(entry);
    if (!name) return [];
    const id = text(node?.nodeSlug).replace(/^node-/, "");
    const option = text(node?.selectionName);
    const detail = text(node?.selectionDescription);
    return [{ id, name, option, detail }];
  });
  const keystones = choices.map((choice) => choice.name);
  const masters = list(row.masters).map((entry) => text(record(entry)?.name) || text(record(entry)?.id) || text(entry)).filter(Boolean);
  if (!trees.length && !keystones.length && !masters.length) return null;
  return { trees, keystones, masters, choices: choices.filter((choice) => choice.option || choice.detail) };
}

function requirementsFrom(value: unknown): GuideVariant["requirements"] {
  const row = record(value);
  if (!row) return null;
  const str = Number(row.str);
  const dex = Number(row.dex);
  const int = Number(row.int);
  if (![str, dex, int].some((amount) => Number.isFinite(amount) && amount > 0)) return null;
  return {
    str: Number.isFinite(str) ? str : 0,
    dex: Number.isFinite(dex) ? dex : 0,
    int: Number.isFinite(int) ? int : 0,
  };
}

function tagName(tags: unknown[], group: string): string {
  for (const entry of tags) {
    const row = record(entry);
    if (text(row?.groupSlug) === group) return text(row?.name);
  }
  return "";
}

function questsFrom(value: unknown): GuideQuest[] {
  return list(record(value)?.quests)
    .map((entry) => {
      const row = record(entry);
      const quest = record(row?.quest);
      const reward = record(row?.reward);
      const name = text(quest?.name);
      const rewardText = text(reward?.bakedDescription) || list(reward?.modifiers).map(text).filter(Boolean).join(", ");
      if (!name || !rewardText) return null;
      return {
        act: text(quest?.act) || "Quests",
        area: text(quest?.area),
        name,
        reward: rewardText,
      };
    })
    .filter((quest): quest is GuideQuest => quest != null);
}

/** Turns one Mobalytics build document into the guide Reliquary keeps on disk. */
export function parseMobalyticsDocument(source: unknown, url: string, fetchedAt: string): GuideDocument | null {
  const doc = record(source);
  const data = record(doc?.data);
  const content = list(doc?.content);
  if (!doc || !data) return null;
  const blocks = contentById(content);
  const variantWidget = [...blocks.values()].find((block) => block.__typename === "NgfDocumentCmWidgetContentVariantsV1");
  const variantRows = list(record(variantWidget?.data)?.childrenVariants);
  const builds = list(record(data.buildVariants)?.values);
  const buildById = new Map(builds.map((entry) => [text(record(entry)?.id), record(entry)]));
  const variants: GuideVariant[] = [];
  for (const entry of variantRows) {
    const row = record(entry);
    const id = text(row?.id);
    if (!row || !id) continue;
    const children = list(row.childrenIds).map((child) => blocks.get(text(child)));
    const equipmentBlock = children.find((block) => block?.__typename === "Poe2DocumentUgWidgetEquipmentV1");
    const gemBlock = children.find((block) => block?.__typename === "Poe2DocumentUgWidgetSkillGemsV1");
    const treeBlock = children.find((block) => block?.__typename === "Poe2DocumentUgWidgetPassiveTreeV1");
    const atlasBlock = children.find((block) => block?.__typename === "Poe2DocumentUgWidgetAtlasTreeV1");
    const build = buildById.get(id);
    const gear = gearFrom(record(build?.equipment));
    const skillGems = record(build?.skillGems);
    const passive = record(build?.passiveTree);
    const trees = (
      [
        ["Main", treeFrom(passive?.mainTree)],
        ["Weapon set 1", treeFrom(passive?.set1Tree)],
        ["Weapon set 2", treeFrom(passive?.set2Tree)],
        ["Weapon set 3", treeFrom(passive?.set3Tree)],
        ["Ascendancy", treeFrom(passive?.ascendancyTree)],
      ] as Array<[string, GuideTree]>
    )
      .filter((entry) => entry[1].nodes.length > 0 || entry[1].allocated > 0)
      .map(([label, tree]) => ({ label, tree }));
    variants.push({
      id,
      title: text(row.title) || "Variant",
      gearNotes: widgetNotes(equipmentBlock, "descriptionPoeEquipment"),
      gearPriority: gear.priority,
      gear: gear.pieces,
      requirements: requirementsFrom(skillGems?.gemRequirements),
      skillNotes: widgetNotes(gemBlock, "descriptionPoeSkillGems"),
      skills: skillsFrom(skillGems?.gems),
      treeNotes: widgetNotes(treeBlock, "descriptionPoe2PassiveTree"),
      trees,
      atlasNotes: widgetNotes(atlasBlock, "descriptionPoe2AtlasTree"),
      atlas: atlasFrom(build?.atlasTree),
    });
  }
  const overviewBlock = [...blocks.values()].find(
    (block) => block.__typename === "NgfDocumentCmWidgetRichTextSimplifiedV2" && text(record(block.data)?.title) === "Build Overview",
  );
  const strengthBlock = [...blocks.values()].find((block) => block.__typename === "NgfDocumentCmWidgetStrengthsAndWeaknessesV1");
  const strengthData = record(strengthBlock?.data);
  const tags = list(record(doc.tags)?.data);
  const author = record(doc.author);
  return {
    url,
    title: text(data.name) || "Guide",
    author: text(record(author?.user)?.displayName) || text(author?.name),
    updatedAt: text(doc.updatedAt),
    fetchedAt,
    className: tagName(tags, "class"),
    ascendancy: tagName(tags, "ascendancy"),
    sourceId: text(doc.id) || undefined,
    overview: lexicalBlocks(record(record(record(overviewBlock?.data)?.simplifiedContent)?.value)),
    strengths: linesOf(lexicalBlocks(record(record(strengthData?.strengths)?.value))),
    weaknesses: linesOf(lexicalBlocks(record(record(strengthData?.weaknesses)?.value))),
    variants,
    quests: questsFrom(data.questRewards),
  };
}
