import type { GuideDiff, GuideDiffLine, GuideDocument, GuideVariant, TextBlock } from "./guides.js";

function textOf(blocks: TextBlock[] | undefined): string {
  return (blocks ?? []).map((block) => block.text).filter(Boolean).join("\n");
}

function push(lines: GuideDiffLine[], path: string, before: string, after: string): void {
  if (before === after) return;
  if (!before && after) lines.push({ kind: "added", path, after });
  else if (before && !after) lines.push({ kind: "removed", path, before });
  else lines.push({ kind: "changed", path, before, after });
}

function variantLabel(variant: GuideVariant): string {
  return variant.title || variant.id;
}

function gearText(variant: GuideVariant): string {
  return variant.gear
    .map((piece) => `${piece.set ?? "shared"} ${piece.slot}: ${piece.name}${piece.mods.length ? ` (${piece.mods.join("; ")})` : ""}`)
    .sort()
    .join("\n");
}

function skillText(variant: GuideVariant): string {
  return variant.skills
    .map((skill) => `${skill.name}${skill.supports.length ? ` [${skill.supports.map((support) => support.name).join(", ")}]` : ""}`)
    .join("\n");
}

function treeText(variant: GuideVariant): string {
  return variant.trees
    .map((entry) => `${entry.label}: ${(entry.tree.ids ?? []).join(", ") || entry.tree.nodes.map((node) => node.name).join(", ")}`)
    .join("\n");
}

function atlasText(variant: GuideVariant): string {
  if (!variant.atlas) return "";
  const trees = variant.atlas.trees.map((tree) => `${tree.label}: ${tree.nodes.map((node) => node.name).join(", ") || tree.ids.join(", ")}`);
  const picks = (variant.atlas.choices ?? []).map((choice) => `${choice.name}: ${choice.option || choice.detail}`);
  return [...trees, picks.length ? `Choices: ${picks.join(", ")}` : "", variant.atlas.keystones.length ? `Keystones: ${variant.atlas.keystones.join(", ")}` : "", variant.atlas.masters.length ? `Masters: ${variant.atlas.masters.join(", ")}` : ""]
    .filter(Boolean)
    .join("\n");
}

function flatten(document: GuideDocument): Map<string, string> {
  const rows = new Map<string, string>();
  rows.set("Title", document.title);
  rows.set("Author", document.author);
  rows.set("Class", [document.className, document.ascendancy].filter(Boolean).join(" · "));
  rows.set("Updated", document.updatedAt);
  rows.set("Overview", textOf(document.overview));
  rows.set("Strengths", document.strengths.join("\n"));
  rows.set("Weaknesses", document.weaknesses.join("\n"));
  rows.set("Quests", document.quests.map((quest) => `${quest.act} ${quest.area} ${quest.name}: ${quest.reward}`).join("\n"));
  for (const variant of document.variants) {
    const prefix = variantLabel(variant);
    rows.set(`${prefix} / Gear`, gearText(variant));
    rows.set(`${prefix} / Gear notes`, textOf(variant.gearNotes));
    rows.set(`${prefix} / Skills`, skillText(variant));
    rows.set(`${prefix} / Skill notes`, textOf(variant.skillNotes));
    rows.set(`${prefix} / Passives`, treeText(variant));
    rows.set(`${prefix} / Tree notes`, textOf(variant.treeNotes));
    rows.set(`${prefix} / Atlas`, atlasText(variant));
    rows.set(`${prefix} / Atlas notes`, textOf(variant.atlasNotes));
  }
  return rows;
}

/** Compares the newly saved guide with the copy that was on disk before the refresh. */
export function diffGuides(previous: GuideDocument, next: GuideDocument, comparedAt = new Date().toISOString()): GuideDiff {
  const before = flatten(previous);
  const after = flatten(next);
  const keys = [...new Set([...before.keys(), ...after.keys()])];
  const lines: GuideDiffLine[] = [];
  for (const key of keys) push(lines, key, before.get(key) ?? "", after.get(key) ?? "");
  return { comparedAt, previousFetchedAt: previous.fetchedAt, lines };
}
