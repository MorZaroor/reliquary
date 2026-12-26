import { cleanPassiveText } from "./passiveTree.js";

export interface AtlasChoice {
  id: string;
  lines: string[];
}

export interface AtlasNode {
  id: string;
  x: number;
  y: number;
  name: string;
  stats: string[];
  kind: "small" | "notable" | "keystone" | "start";
  subtree: string;
  choices: AtlasChoice[];
}

export interface AtlasEdge {
  a: string;
  b: string;
}

export interface AtlasTreeData {
  nodes: AtlasNode[];
  edges: AtlasEdge[];
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function cleanChoiceText(line: string): string {
  return cleanPassiveText(line.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, ""));
}

function choiceLines(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((line) => cleanChoiceText(String(line))).filter(Boolean);
}

function kindOf(node: Record<string, unknown>, roots: Set<string>, id: string): AtlasNode["kind"] {
  if (roots.has(id) || node.is_atlas_root === true) return "start";
  if (node.is_keystone === true) return "keystone";
  if (node.is_notable === true) return "notable";
  return "small";
}

/** Turns the RePoE atlas export into positioned nodes and connections. */
export function compileAtlasTree(data: unknown): AtlasTreeData {
  const source = record(data);
  const passives = record(source?.passives) ?? {};
  const groups = Array.isArray(source?.groups) ? source.groups : [];
  const radii = Array.isArray(source?.orbit_radii) ? source.orbit_radii.map((value) => Number(value)) : [];
  const perOrbit = Array.isArray(source?.skills_per_orbit) ? source.skills_per_orbit.map((value) => Number(value)) : [];
  const roots = new Set((Array.isArray(source?.roots) ? source.roots : []).map((value) => String(value)));
  const nodes: AtlasNode[] = [];
  const seen = new Set<string>();
  const edges: AtlasEdge[] = [];
  const edgeKeys = new Set<string>();

  for (const groupValue of groups) {
    const group = record(groupValue);
    if (!group || typeof group.x !== "number" || typeof group.y !== "number") continue;
    const passivesInGroup = Array.isArray(group.passives) ? group.passives : [];
    for (const passiveValue of passivesInGroup) {
      const passive = record(passiveValue);
      if (!passive) continue;
      const id = String(passive.hash ?? "");
      const raw = record(passives[id]);
      if (!id || !raw || seen.has(id)) continue;
      const radius = Number(passive.radius ?? 0);
      const orbit = Number(passive.position_clockwise ?? 0);
      const slots = perOrbit[radius] || 1;
      const angle = (2 * Math.PI * orbit) / slots;
      const reach = radii[radius] || 0;
      const stats = Array.isArray(raw.stat_text) ? raw.stat_text.map((line) => cleanPassiveText(String(line))).filter(Boolean) : [];
      const subtree = record(raw.atlas_subtree);
      nodes.push({
        id,
        x: group.x + reach * Math.sin(angle),
        y: group.y - reach * Math.cos(angle),
        name: typeof raw.name === "string" && raw.name ? raw.name : id,
        stats,
        kind: kindOf(raw, roots, id),
        subtree: typeof subtree?.id === "string" ? subtree.id : "",
        choices: [],
      });
      seen.add(id);
      for (const link of Array.isArray(passive.connections) ? passive.connections : []) {
        const other = String(link);
        if (!other || other === id) continue;
        const key = id < other ? `${id}|${other}` : `${other}|${id}`;
        if (edgeKeys.has(key)) continue;
        edgeKeys.add(key);
        edges.push({ a: id, b: other });
      }
    }
  }
  return { nodes, edges: edges.filter((edge) => seen.has(edge.a) && seen.has(edge.b)) };
}

/** Copies each choice node's option text onto the compiled atlas. */
export function attachAtlasChoices(tree: AtlasTreeData, source: unknown): AtlasTreeData {
  const nodes = record(record(source)?.nodes) ?? record(source) ?? {};
  for (const node of tree.nodes) {
    const raw = record(nodes[node.id]);
    const effects = Array.isArray(raw?.variantEffects) ? raw.variantEffects : [];
    node.choices = effects.flatMap((entry) => {
      const effect = record(entry);
      const lines = choiceLines(effect?.stats);
      if (!lines.length) return [];
      return [{ id: String(effect?.effect ?? lines[0]), lines }];
    });
  }
  return tree;
}

function plain(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/** The option a guide picked, matched by the saved effect text. */
export function chosenAtlasChoice(node: AtlasNode, detail: string, option = ""): AtlasChoice | null {
  const want = plain(detail);
  const named = plain(option);
  if (!want && !named) return null;
  return node.choices.find((choice) => {
    const text = plain(choice.lines.join(" "));
    return (want && (text === want || text.includes(want) || want.includes(text))) || (named && text === named);
  }) ?? null;
}

export function atlasNodeSize(kind: AtlasNode["kind"]): number {
  if (kind === "start") return 78;
  if (kind === "keystone") return 64;
  if (kind === "notable") return 48;
  return 28;
}
