/** Official Path of Exile 2 passive tree, trimmed to what the guide view draws. */

export interface TreeNode {
  id: string;
  x: number;
  y: number;
  name: string;
  stats: string[];
  kind: "small" | "notable" | "keystone" | "jewel" | "start";
  ascendancy: string | null;
  icon: string | null;
}

export interface TreeEdge {
  a: string;
  b: string;
  cx: number | null;
  cy: number | null;
}

export interface TreeAscendancy {
  id: string;
  name: string;
  ox: number;
  oy: number;
  start: string;
}

export interface TreeClass {
  name: string;
  start: string;
  ascendancies: TreeAscendancy[];
}

export interface SpriteFrame {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PassiveTreeData {
  nodes: TreeNode[];
  edges: TreeEdge[];
  classes: TreeClass[];
  sprites: Record<string, SpriteFrame>;
  /** Sprite sheet as a data URL. */
  sheet: string;
}

interface RawNode {
  name?: string;
  icon?: string;
  stats?: string[];
  x?: number;
  y?: number;
  out?: Array<string | number>;
  ascendancyId?: string;
  classStartIndex?: number[];
  isNotable?: boolean;
  isKeystone?: boolean;
  isJewelSocket?: boolean;
  isMastery?: boolean;
  isAscendancyStart?: boolean;
}

/** Turns the export's `[Tag]` and `[Tag|Tag]` markup into readable words. */
export function cleanPassiveText(line: string): string {
  return line.replace(/\[([^|\]]+)(?:\|([^\]]+))?\]/g, (_match, word: string, display?: string) => display ?? word).replace(/\s+/g, " ").trim();
}

export function nodeSize(kind: TreeNode["kind"]): number {
  if (kind === "start") return 140;
  if (kind === "keystone") return 118;
  if (kind === "notable") return 86;
  if (kind === "jewel") return 64;
  return 52;
}

/** Moves an ascendancy cluster from its parking spot onto its class. */
export function ascendancyShift(
  classStart: { x: number; y: number },
  offset: { ox: number; oy: number },
  ascendancyStart: { x: number; y: number },
): { dx: number; dy: number } {
  return {
    dx: classStart.x + offset.ox - ascendancyStart.x,
    dy: classStart.y + offset.oy - ascendancyStart.y,
  };
}

function kindOf(node: RawNode): TreeNode["kind"] {
  if (node.classStartIndex?.length) return "start";
  if (node.isKeystone) return "keystone";
  if (node.isJewelSocket) return "jewel";
  if (node.isNotable || node.isMastery || node.isAscendancyStart) return "notable";
  return "small";
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? value as Record<string, unknown> : null;
}

/** Builds the drawable tree from the official export and its sprite frames. */
export function compilePassiveTree(data: unknown, frames: unknown): Omit<PassiveTreeData, "sheet"> {
  const source = record(data);
  const rawNodes = record(source?.nodes) ?? {};
  const nodes: TreeNode[] = [];
  const byId = new Map<string, RawNode>();
  for (const [id, value] of Object.entries(rawNodes)) {
    const node = record(value) as RawNode | null;
    if (!node || typeof node.x !== "number" || typeof node.y !== "number") continue;
    byId.set(id, node);
    const stats = Array.isArray(node.stats) ? node.stats.map((line) => cleanPassiveText(String(line))).filter(Boolean) : [];
    nodes.push({
      id,
      x: node.x,
      y: node.y,
      name: typeof node.name === "string" ? node.name : "",
      stats,
      kind: kindOf(node),
      ascendancy: typeof node.ascendancyId === "string" ? node.ascendancyId : null,
      icon: typeof node.icon === "string" && node.icon ? node.icon : null,
    });
  }
  const seen = new Set<string>();
  const edges: TreeEdge[] = [];
  const add = (a: string, b: string, cx: number | null, cy: number | null) => {
    if (!byId.has(a) || !byId.has(b) || a === b) return;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (seen.has(key)) return;
    seen.add(key);
    edges.push({ a, b, cx, cy });
  };
  const rawEdges = Array.isArray(source?.edges) ? source.edges : [];
  for (const value of rawEdges) {
    const edge = record(value);
    if (!edge) continue;
    const a = String(edge.from ?? "");
    const b = String(edge.to ?? "");
    if (a === "root" || b === "root") continue;
    const cx = typeof edge.orbitX === "number" ? edge.orbitX : null;
    const cy = typeof edge.orbitY === "number" ? edge.orbitY : null;
    add(a, b, cx, cy);
  }
  for (const [id, node] of byId) {
    for (const out of node.out ?? []) add(id, String(out), null, null);
  }
  const rawClasses = Array.isArray(source?.classes) ? source.classes : [];
  const classes: TreeClass[] = [];
  rawClasses.forEach((value, index) => {
    const row = record(value);
    if (!row || typeof row.name !== "string") return;
    const start = [...byId.entries()].find(([, node]) => node.classStartIndex?.includes(index))?.[0];
    if (!start) return;
    const ascendancies: TreeAscendancy[] = [];
    for (const entry of Array.isArray(row.ascendancies) ? row.ascendancies : []) {
      const ascendancy = record(entry);
      if (!ascendancy || typeof ascendancy.id !== "string" || typeof ascendancy.name !== "string") continue;
      const ascendancyStart = [...byId.entries()].find(([, node]) => node.isAscendancyStart && node.ascendancyId === ascendancy.id)?.[0];
      if (!ascendancyStart) continue;
      ascendancies.push({
        id: ascendancy.id,
        name: ascendancy.name,
        ox: typeof ascendancy.offsetX === "number" ? ascendancy.offsetX : 0,
        oy: typeof ascendancy.offsetY === "number" ? ascendancy.offsetY : 0,
        start: ascendancyStart,
      });
    }
    classes.push({ name: row.name, start, ascendancies });
  });
  const sprites: Record<string, SpriteFrame> = {};
  const frameRoot = record(frames);
  const frameMap = record(frameRoot?.frames) ?? {};
  for (const [key, value] of Object.entries(frameMap)) {
    const frame = record(record(value)?.frame);
    if (!frame) continue;
    const x = Number(frame.x);
    const y = Number(frame.y);
    const w = Number(frame.w);
    const h = Number(frame.h);
    if ([x, y, w, h].every((amount) => Number.isFinite(amount))) sprites[key] = { x, y, w, h };
  }
  return { nodes, edges, classes, sprites };
}
