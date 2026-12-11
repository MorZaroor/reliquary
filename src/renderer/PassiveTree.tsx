import { useEffect, useRef, useState } from "react";
import { bridge } from "./bridge-client";
import {
  ascendancyPlacement,
  backdropFrameKey,
  classDiscRadius,
  classesAtStart,
  nodeSize,
  ringRotation,
  samePassiveName,
  type ClassBackdrop,
  type PassiveTreeData,
  type SpriteFrame,
  type TreeNode,
} from "../core/passiveTree";

interface Camera {
  scale: number;
  x: number;
  y: number;
}

interface Shift {
  dx: number;
  dy: number;
  scale: number;
  ascendancy: string | null;
  start: string | null;
}

/** The ornamental ring is a little larger than the portrait, so its metal sits outside the class starts. */
const RING_OVERSHOOT = 1.36;

const EMPTY: Camera = { scale: 0.2, x: 0, y: 0 };

let loaded: { data: PassiveTreeData; image: HTMLImageElement } | null = null;
let loading: Promise<{ data: PassiveTreeData; image: HTMLImageElement }> | null = null;

function loadTree(): Promise<{ data: PassiveTreeData; image: HTMLImageElement }> {
  if (loaded) return Promise.resolve(loaded);
  loading ??= bridge().readPassiveTree().then((data) => new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      loaded = { data, image };
      resolve(loaded);
    };
    image.onerror = () => reject(new Error("The passive tree icons could not be loaded."));
    image.src = data.sheet;
  }));
  return loading;
}

function layout(tree: PassiveTreeData, className: string, ascendancy: string): Shift {
  const found = tree.classes.find((entry) => samePassiveName(entry.name, className));
  const branch = found?.ascendancies.find((entry) => samePassiveName(entry.name, ascendancy)) ?? null;
  const ascendancyStart = branch ? tree.nodes.find((node) => node.id === branch.start) : undefined;
  if (!found || !branch || !ascendancyStart) return { dx: 0, dy: 0, scale: 1, ascendancy: null, start: found?.start ?? null };
  const points = tree.nodes.filter((node) => node.ascendancy === branch.id);
  return { ...ascendancyPlacement(branch, ascendancyStart, points, classDiscRadius(discPoints(tree))), ascendancy: branch.id, start: found.start };
}

function place(node: TreeNode, shift: Shift): { x: number; y: number } | null {
  if (node.ascendancy && node.ascendancy !== shift.ascendancy) return null;
  if (node.ascendancy) return { x: node.x * shift.scale + shift.dx, y: node.y * shift.scale + shift.dy };
  return { x: node.x, y: node.y };
}

function drawnSize(node: TreeNode, shift: Shift): number {
  return nodeSize(node.kind) * (node.ascendancy ? shift.scale : 1);
}

function discPoints(tree: PassiveTreeData): Array<{ x: number; y: number }> {
  const seen = new Set<string>();
  const points: Array<{ x: number; y: number }> = [];
  for (const entry of tree.classes) {
    if (seen.has(entry.start)) continue;
    seen.add(entry.start);
    const node = tree.nodes.find((item) => item.id === entry.start);
    if (node) points.push(node);
  }
  return points;
}

function drawPortrait(
  context: CanvasRenderingContext2D,
  tree: PassiveTreeData,
  className: string,
  ascendancy: string,
  image: HTMLImageElement,
  frames: Record<string, SpriteFrame>,
) {
  const found = tree.classes.find((entry) => samePassiveName(entry.name, className));
  if (!found) return;
  const names = found.ascendancies.map((entry) => entry.name);
  const frame = frames[backdropFrameKey(found.name, names, ascendancy)] ?? frames[backdropFrameKey(found.name, [], "")];
  if (!frame) return;
  const radius = classDiscRadius(discPoints(tree));
  context.drawImage(image, frame.x, frame.y, frame.w, frame.h, -radius, -radius, radius * 2, radius * 2);
}

function drawRing(
  context: CanvasRenderingContext2D,
  tree: PassiveTreeData,
  className: string,
  image: HTMLImageElement,
  frames: Record<string, SpriteFrame>,
) {
  const active = frames["startNode:MainCircleActive"];
  const ring = frames["startNode:MainCircle"];
  if (!active && !ring) return;
  const size = classDiscRadius(discPoints(tree)) * 2 * RING_OVERSHOOT;
  const found = tree.classes.find((entry) => samePassiveName(entry.name, className));
  const witch = tree.classes.find((entry) => samePassiveName(entry.name, "Witch"));
  const classStart = found ? tree.nodes.find((node) => node.id === found.start) : undefined;
  const witchStart = witch ? tree.nodes.find((node) => node.id === witch.start) : undefined;
  const rotation = classStart && witchStart ? ringRotation(classStart, witchStart) : 0;
  const paint = (frame: SpriteFrame, angle: number) => {
    context.save();
    context.rotate(angle);
    context.drawImage(image, frame.x, frame.y, frame.w, frame.h, -size / 2, -size / 2, size, size);
    context.restore();
  };
  if (active) paint(active, rotation);
  if (ring) paint(ring, 0);
}

function taken(ids: string[], shift: Shift): Set<string> {
  const set = new Set(ids);
  if (set.size > 0 && shift.start) set.add(shift.start);
  return set;
}

function fit(tree: PassiveTreeData, ids: Set<string>, shift: Shift, width: number, height: number): Camera {
  const points = tree.nodes.flatMap((node) => {
    if (ids.size > 0 && !ids.has(node.id)) return [];
    const point = place(node, shift);
    return point ? [point] : [];
  });
  if (points.length === 0 || width < 2 || height < 2) return EMPTY;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  const spanX = Math.max(240, maxX - minX + 360);
  const spanY = Math.max(240, maxY - minY + 360);
  const scale = Math.min(1.6, Math.max(0.04, Math.min(width / spanX, height / spanY)));
  return { scale, x: width / 2 - ((minX + maxX) / 2) * scale, y: height / 2 - ((minY + maxY) / 2) * scale };
}

function spriteKey(node: TreeNode): string[] {
  const icon = node.icon ?? "";
  const first = node.kind === "keystone" ? "keystoneActive" : node.kind === "small" ? "normalActive" : "notableActive";
  return [`${first}:${icon}`, `notableActive:${icon}`, `normalActive:${icon}`, `keystoneActive:${icon}`];
}

export function PassiveTree({
  className,
  ascendancy,
  allocated,
  focusName,
  focusAt,
}: {
  className: string;
  ascendancy: string;
  allocated: string[];
  focusName: string | null;
  focusAt: number;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const sheet = useRef<HTMLImageElement | null>(null);
  const portrait = useRef<{ className: string; image: HTMLImageElement; frames: Record<string, SpriteFrame> } | null>(null);
  const ring = useRef<{ image: HTMLImageElement; frames: Record<string, SpriteFrame> } | null>(null);
  const tree = useRef<PassiveTreeData | null>(null);
  const camera = useRef<Camera>(EMPTY);
  const drag = useRef<{ px: number; py: number; x: number; y: number } | null>(null);
  const props = useRef({ className, ascendancy, allocated, focusName });
  props.current = { className, ascendancy, allocated, focusName };
  const [status, setStatus] = useState(loaded ? "" : "Loading the passive tree…");
  const [hover, setHover] = useState<{ node: TreeNode; x: number; y: number } | null>(null);
  const [grabbing, setGrabbing] = useState(false);
  const drawRef = useRef<() => void>(() => undefined);

  function draw() {
    const element = frame.current;
    const surface = canvas.current;
    const data = tree.current;
    const image = sheet.current;
    if (!element || !surface || !data || !image) return;
    const rect = element.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.floor(rect.width * ratio));
    const height = Math.max(1, Math.floor(rect.height * ratio));
    if (surface.width !== width || surface.height !== height) {
      surface.width = width;
      surface.height = height;
    }
    const context = surface.getContext("2d");
    if (!context) return;
    const { scale, x, y } = camera.current;
    const shift = layout(data, props.current.className, props.current.ascendancy);
    const ids = taken(props.current.allocated, shift);
    const pad = 1800;
    const left = -x / scale - pad;
    const top = -y / scale - pad;
    const right = (rect.width - x) / scale + pad;
    const bottom = (rect.height - y) / scale + pad;
    const positions = new Map<string, { x: number; y: number; node: TreeNode }>();
    for (const node of data.nodes) {
      const point = place(node, shift);
      if (!point) continue;
      if (point.x < left || point.x > right || point.y < top || point.y > bottom) continue;
      positions.set(node.id, { ...point, node });
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, rect.width, rect.height);
    context.setTransform(ratio * scale, 0, 0, ratio * scale, ratio * x, ratio * y);
    context.lineCap = "round";
    const art = portrait.current;
    if (art && samePassiveName(art.className, props.current.className)) {
      drawPortrait(context, data, props.current.className, props.current.ascendancy, art.image, art.frames);
    }
    const ornament = ring.current;
    if (ornament) drawRing(context, data, props.current.className, ornament.image, ornament.frames);
    for (const edge of data.edges) {
      const from = positions.get(edge.a);
      const to = positions.get(edge.b);
      if (!from || !to) continue;
      const active = ids.has(edge.a) && ids.has(edge.b);
      let cx = edge.cx;
      let cy = edge.cy;
      if (cx !== null && cy !== null && from.node.ascendancy && from.node.ascendancy === to.node.ascendancy) {
        cx = cx * shift.scale + shift.dx;
        cy = cy * shift.scale + shift.dy;
      }
      context.strokeStyle = active ? "rgba(214, 176, 92, 0.95)" : "rgba(92, 78, 58, 0.85)";
      context.lineWidth = (active ? 5 : 3) / scale;
      context.beginPath();
      if (cx === null || cy === null) {
        context.moveTo(from.x, from.y);
        context.lineTo(to.x, to.y);
      } else {
        const radius = Math.hypot(from.x - cx, from.y - cy);
        const start = Math.atan2(from.y - cy, from.x - cx);
        const end = Math.atan2(to.y - cy, to.x - cx);
        let sweep = end - start;
        if (sweep > Math.PI) sweep -= Math.PI * 2;
        if (sweep < -Math.PI) sweep += Math.PI * 2;
        context.arc(cx, cy, radius, start, start + sweep, sweep < 0);
      }
      context.stroke();
    }
    for (const point of positions.values()) {
      const size = drawnSize(point.node, shift);
      const frameKey = spriteKey(point.node).find((key) => data.sprites[key]);
      const sprite = frameKey ? data.sprites[frameKey] : undefined;
      const active = ids.has(point.node.id);
      context.globalAlpha = active ? 1 : 0.62;
      if (sprite && size * scale >= 8) context.drawImage(image, sprite.x, sprite.y, sprite.w, sprite.h, point.x - size / 2, point.y - size / 2, size, size);
      else {
        context.fillStyle = "#3a3228";
        context.beginPath();
        context.arc(point.x, point.y, size / 2, 0, Math.PI * 2);
        context.fill();
      }
      if (active) {
        context.globalAlpha = 1;
        context.strokeStyle = "#e6c36a";
        context.lineWidth = 4 / scale;
        context.beginPath();
        context.arc(point.x, point.y, size / 2 + 4, 0, Math.PI * 2);
        context.stroke();
      }
    }
    context.globalAlpha = 1;
  }
  drawRef.current = draw;

  function frameSize(): { width: number; height: number } {
    const rect = frame.current?.getBoundingClientRect();
    return { width: rect?.width ?? 800, height: rect?.height ?? 600 };
  }

  function showBuild() {
    const data = tree.current;
    if (!data) return;
    const { width, height } = frameSize();
    const shift = layout(data, props.current.className, props.current.ascendancy);
    camera.current = fit(data, taken(props.current.allocated, shift), shift, width, height);
    drawRef.current();
  }

  useEffect(() => {
    let gone = false;
    loadTree().then((result) => {
      if (gone) return;
      tree.current = result.data;
      sheet.current = result.image;
      setStatus("");
      showBuild();
    }).catch((error: unknown) => {
      if (!gone) setStatus(error instanceof Error ? error.message : "The passive tree could not be loaded.");
    });
    return () => {
      gone = true;
    };
  }, []);

  useEffect(() => {
    let gone = false;
    void bridge().readGroupRing().then((art: ClassBackdrop | null) => {
      if (gone || !art) return;
      const image = new Image();
      image.onload = () => {
        if (gone) return;
        ring.current = { image, frames: art.frames };
        drawRef.current();
      };
      image.src = art.sheet;
    }).catch(() => undefined);
    return () => {
      gone = true;
    };
  }, []);

  useEffect(() => {
    let gone = false;
    portrait.current = null;
    void bridge().readClassBackdrop(className).then((art: ClassBackdrop | null) => {
      if (gone || !art) return;
      const image = new Image();
      image.onload = () => {
        if (gone) return;
        portrait.current = { className: art.className, image, frames: art.frames };
        drawRef.current();
      };
      image.src = art.sheet;
    }).catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [className]);

  useEffect(() => {
    if (status) return;
    showBuild();
  }, [status, className, ascendancy, allocated.join("|")]);

  useEffect(() => {
    const data = tree.current;
    const element = frame.current;
    if (!data || !focusName || !element || status) return;
    const node = data.nodes.find((entry) => entry.name === focusName);
    const point = node ? place(node, layout(data, className, ascendancy)) : null;
    if (!point) return;
    const rect = element.getBoundingClientRect();
    camera.current = { ...camera.current, x: rect.width / 2 - point.x * camera.current.scale, y: rect.height / 2 - point.y * camera.current.scale };
    drawRef.current();
  }, [focusName, focusAt, status]);

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const originX = event.clientX - rect.left;
      const originY = event.clientY - rect.top;
      const current = camera.current;
      const scale = Math.min(3, Math.max(0.03, current.scale * (event.deltaY < 0 ? 1.12 : 1 / 1.12)));
      const ratio = scale / current.scale;
      camera.current = { scale, x: originX - (originX - current.x) * ratio, y: originY - (originY - current.y) * ratio };
      drawRef.current();
    };
    const observer = new ResizeObserver(() => drawRef.current());
    observer.observe(element);
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      observer.disconnect();
      element.removeEventListener("wheel", onWheel);
    };
  }, []);

  function zoomBy(factor: number) {
    const { width, height } = frameSize();
    const current = camera.current;
    const scale = Math.min(3, Math.max(0.03, current.scale * factor));
    const ratio = scale / current.scale;
    camera.current = { scale, x: width / 2 - (width / 2 - current.x) * ratio, y: height / 2 - (height / 2 - current.y) * ratio };
    drawRef.current();
  }

  function nodeAt(clientX: number, clientY: number): TreeNode | null {
    const data = tree.current;
    const element = frame.current;
    if (!data || !element) return null;
    const rect = element.getBoundingClientRect();
    const { scale, x, y } = camera.current;
    const worldX = (clientX - rect.left - x) / scale;
    const worldY = (clientY - rect.top - y) / scale;
    const shift = layout(data, props.current.className, props.current.ascendancy);
    let best: { node: TreeNode; distance: number } | null = null;
    for (const node of data.nodes) {
      const point = place(node, shift);
      if (!point) continue;
      const distance = Math.hypot(point.x - worldX, point.y - worldY);
      if (distance <= drawnSize(node, shift) / 2 + 8 && (!best || distance < best.distance)) best = { node, distance };
    }
    return best?.node ?? null;
  }

  const hovered = hover?.node;
  const startNames = hovered?.kind === "start" && tree.current ? classesAtStart(tree.current.classes, hovered.id) : [];
  const label = hovered?.kind === "start"
    ? "Class start"
    : hovered?.kind === "keystone"
      ? "Keystone"
      : hovered?.kind === "notable"
        ? "Notable"
        : hovered?.kind === "jewel"
          ? "Jewel socket"
          : "Small passive";
  return (
    <div
      className={`passive-tree${grabbing ? " grabbing" : ""}`}
      ref={frame}
      onPointerDown={(event) => {
        if ((event.target as HTMLElement).closest("button")) return;
        drag.current = { px: event.clientX, py: event.clientY, x: camera.current.x, y: camera.current.y };
        setGrabbing(true);
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (start) {
          camera.current = { ...camera.current, x: start.x + event.clientX - start.px, y: start.y + event.clientY - start.py };
          drawRef.current();
          return;
        }
        const node = nodeAt(event.clientX, event.clientY);
        setHover((current) => {
          if (current?.node.id === node?.id && node) return { node, x: event.clientX, y: event.clientY };
          return node ? { node, x: event.clientX, y: event.clientY } : null;
        });
      }}
      onPointerUp={() => {
        drag.current = null;
        setGrabbing(false);
      }}
      onPointerLeave={() => setHover(null)}
    >
      <canvas ref={canvas} />
      {status && <p className="tree-status">{status}</p>}
      <div className="tree-zoom">
        <button type="button" onClick={() => zoomBy(1.25)}>+</button>
        <button type="button" onClick={() => zoomBy(1 / 1.25)}>−</button>
        <button type="button" onClick={showBuild}>Fit</button>
      </div>
      {hovered && hover && (
        <aside className="hover-card" style={{ left: Math.min(hover.x + 16, window.innerWidth - 340), top: Math.min(hover.y + 16, window.innerHeight - 220), width: 320 }}>
          <p>{label}</p>
          <h2>{startNames.length ? startNames.join(" · ") : hovered.name}</h2>
          {hovered.stats.length > 0 && <ul>{hovered.stats.map((line) => <li key={line}>{line}</li>)}</ul>}
        </aside>
      )}
    </div>
  );
}
