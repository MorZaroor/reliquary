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

export interface ClassBackdrop {
  className: string;
  frames: Record<string, SpriteFrame>;
  /** Sprite sheet as a data URL. */
  sheet: string;
}

export interface PassiveTreeData {
  nodes: TreeNode[];
  edges: TreeEdge[];
  classes: TreeClass[];
  sprites: Record<string, SpriteFrame>;
  /** Sprite sheet as a data URL. */
  sheet: string;
}

interface RawConnection {
  to?: string | number;
  orbitX?: number;
  orbitY?: number;
}

interface RawNode {
  name?: string;
  icon?: string;
  stats?: string[];
  x?: number;
  y?: number;
  group?: string | number;
  orbit?: number;
  out?: Array<string | number>;
  connections?: RawConnection[];
  /** A choice node. The link into it is not drawn. */
  hideConnection?: boolean;
  ascendancyId?: string;
  classStartIndex?: number[];
  isNotable?: boolean;
  isKeystone?: boolean;
  isJewelSocket?: boolean;
  isMastery?: boolean;
  isAscendancyStart?: boolean;
}

/** Guide sites and the official tree punctuate the same name differently. */
export function samePassiveName(left: string, right: string): boolean {
  const plain = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const name = plain(left);
  return name.length > 0 && name === plain(right);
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

export function classesAtStart(classes: TreeClass[], startId: string): string[] {
  return classes.filter((entry) => entry.start === startId).map((entry) => entry.name);
}

/** The central portrait is as wide as the ring the class starts sit on. */
export function classDiscRadius(points: Array<{ x: number; y: number }>): number {
  if (!points.length) return 1470;
  return points.reduce((sum, point) => sum + Math.hypot(point.x, point.y), 0) / points.length;
}

/** Class0 is the class portrait. Class1 is the first ascendancy, and so on. */
export function backdropFrameKey(className: string, ascendancyNames: string[], ascendancy: string): string {
  const index = ascendancyNames.findIndex((name) => samePassiveName(name, ascendancy));
  return `class${className}:Class${index >= 0 ? index + 1 : 0}`;
}

/**
 * The ascendancy may reach this far across the class disc. The class start
 * sits on the rim, so the nodes stop just inside it.
 */
export const ASCENDANCY_FILL = 0.94;

/**
 * Parks the ascendancy start at the inverse of its panel offset — on the
 * line from the origin toward that class, just inside the disc — then grows
 * the cluster around that start until the farthest node fills the disc.
 * `x * scale + dx` is the drawn position.
 */
export function ascendancyPlacement(
  offset: { ox: number; oy: number },
  ascendancyStart: { x: number; y: number },
  points: Array<{ x: number; y: number }>,
  discRadius: number,
): { dx: number; dy: number; scale: number } {
  const targetX = -offset.ox;
  const targetY = -offset.oy;
  const originX = ascendancyStart.x;
  const originY = ascendancyStart.y;
  const identity = { scale: 1, dx: targetX - originX, dy: targetY - originY };
  const limit = Math.max(1, discRadius) * ASCENDANCY_FILL;
  if (Math.hypot(targetX, targetY) >= limit) return identity;
  let reach = 0;
  for (const point of points) reach = Math.max(reach, Math.hypot(point.x - originX, point.y - originY));
  if (reach < 1) return identity;
  let low = 0.2;
  let high = 4;
  for (let step = 0; step < 24; step += 1) {
    const scale = (low + high) / 2;
    let max = 0;
    for (const point of points) {
      const x = targetX + (point.x - originX) * scale;
      const y = targetY + (point.y - originY) * scale;
      max = Math.max(max, Math.hypot(x, y));
    }
    if (max > limit) high = scale;
    else low = scale;
  }
  return { scale: low, dx: targetX - originX * low, dy: targetY - originY * low };
}

/** The ring's glow is painted at the Witch. This turns it toward the selected class. */
export function ringRotation(classStart: { x: number; y: number }, witchStart: { x: number; y: number }): number {
  return Math.atan2(classStart.y, classStart.x) - Math.atan2(witchStart.y, witchStart.x);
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

export function spriteFrames(frames: unknown): Record<string, SpriteFrame> {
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
  return sprites;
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
  const groups = new Map<string, { x: number; y: number }>();
  for (const [id, value] of Object.entries(record(source?.groups) ?? {})) {
    const group = record(value);
    if (!group || typeof group.x !== "number" || typeof group.y !== "number") continue;
    groups.set(id, { x: group.x, y: group.y });
  }
  const seen = new Set<string>();
  const edges: TreeEdge[] = [];
  const add = (a: string, b: string, cx: number | null, cy: number | null) => {
    if (!byId.has(a) || !byId.has(b) || a === b || a === "root" || b === "root") return;
    if (byId.get(b)?.hideConnection) return;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (seen.has(key)) return;
    seen.add(key);
    edges.push({ a, b, cx, cy });
  };
  const arcCenter = (node: RawNode, other: RawNode): { x: number; y: number } | null => {
    if (node.group == null || String(node.group) !== String(other.group)) return null;
    const orbit = Number(node.orbit ?? 0);
    if (!(orbit > 0) || orbit !== Number(other.orbit ?? 0)) return null;
    return groups.get(String(node.group)) ?? null;
  };
  const rawEdges = Array.isArray(source?.edges) ? source.edges : [];
  for (const value of rawEdges) {
    const edge = record(value);
    if (!edge) continue;
    const a = String(edge.from ?? "");
    const b = String(edge.to ?? "");
    const cx = typeof edge.orbitX === "number" ? edge.orbitX : null;
    const cy = typeof edge.orbitY === "number" ? edge.orbitY : null;
    add(a, b, cx, cy);
  }
  for (const [id, node] of byId) {
    for (const value of node.connections ?? []) {
      const link = record(value);
      const otherId = String(link?.to ?? "");
      const other = byId.get(otherId);
      if (!link || !other) continue;
      const cx = typeof link.orbitX === "number" ? link.orbitX : null;
      const cy = typeof link.orbitY === "number" ? link.orbitY : null;
      const arc = cx === null || cy === null ? arcCenter(node, other) : null;
      add(id, otherId, cx ?? arc?.x ?? null, cy ?? arc?.y ?? null);
    }
  }
  for (const [id, node] of byId) {
    for (const out of node.out ?? []) {
      const otherId = String(out);
      const other = byId.get(otherId);
      if (!other) continue;
      const arc = arcCenter(node, other);
      add(id, otherId, arc?.x ?? null, arc?.y ?? null);
    }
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
  const sprites = spriteFrames(frames);
  return { nodes, edges, classes, sprites };
}
