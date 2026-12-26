import { useEffect, useRef, useState } from "react";
import { atlasNodeSize, chosenAtlasChoice, type AtlasNode, type AtlasTreeData } from "../core/atlasTree";
import type { GuideAtlasChoice } from "../core/guides";
import { bridge } from "./bridge-client";

interface Camera {
  scale: number;
  x: number;
  y: number;
}

const EMPTY: Camera = { scale: 0.12, x: 0, y: 0 };

let loaded: AtlasTreeData | null = null;
let loading: Promise<AtlasTreeData> | null = null;

function loadTree(): Promise<AtlasTreeData> {
  if (loaded) return Promise.resolve(loaded);
  loading ??= bridge().readAtlasTree().then((data) => {
    loaded = data;
    return data;
  });
  return loading;
}

function fit(tree: AtlasTreeData, ids: Set<string>, width: number, height: number): Camera {
  const points = tree.nodes.filter((node) => ids.size === 0 || ids.has(node.id) || node.kind === "start");
  if (!points.length || width < 2 || height < 2) return EMPTY;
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
  const spanX = Math.max(240, maxX - minX + 280);
  const spanY = Math.max(240, maxY - minY + 280);
  const scale = Math.min(1.4, Math.max(0.04, Math.min(width / spanX, height / spanY)));
  return { scale, x: width / 2 - ((minX + maxX) / 2) * scale, y: height / 2 - ((minY + maxY) / 2) * scale };
}

export function AtlasTree({ allocated, choices = [] }: { allocated: string[]; choices?: GuideAtlasChoice[] }) {
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const tree = useRef<AtlasTreeData | null>(null);
  const camera = useRef<Camera>(EMPTY);
  const drag = useRef<{ px: number; py: number; x: number; y: number } | null>(null);
  const allocatedRef = useRef(allocated);
  allocatedRef.current = allocated;
  const [status, setStatus] = useState(loaded ? "" : "Loading the atlas tree…");
  const [hover, setHover] = useState<{ node: AtlasNode; x: number; y: number } | null>(null);
  const [grabbing, setGrabbing] = useState(false);
  const drawRef = useRef<() => void>(() => undefined);

  function draw() {
    const element = frame.current;
    const surface = canvas.current;
    const data = tree.current;
    if (!element || !surface || !data) return;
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
    const ids = new Set(allocatedRef.current);
    const byId = new Map(data.nodes.map((node) => [node.id, node]));
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, rect.width, rect.height);
    context.setTransform(ratio * scale, 0, 0, ratio * scale, ratio * x, ratio * y);
    context.lineCap = "round";
    for (const edge of data.edges) {
      const from = byId.get(edge.a);
      const to = byId.get(edge.b);
      if (!from || !to) continue;
      const active = ids.has(edge.a) && ids.has(edge.b);
      context.strokeStyle = active ? "rgba(214, 176, 92, 0.95)" : "rgba(92, 78, 58, 0.85)";
      context.lineWidth = (active ? 4 : 2) / scale;
      context.beginPath();
      context.moveTo(from.x, from.y);
      context.lineTo(to.x, to.y);
      context.stroke();
    }
    for (const node of data.nodes) {
      const size = atlasNodeSize(node.kind);
      const active = ids.has(node.id);
      context.globalAlpha = active ? 1 : 0.55;
      context.fillStyle = node.kind === "keystone" ? "#6a4a28" : node.kind === "notable" ? "#4a3c2c" : "#3a3228";
      context.beginPath();
      context.arc(node.x, node.y, size / 2, 0, Math.PI * 2);
      context.fill();
      if (active) {
        context.strokeStyle = "#e6c36a";
        context.lineWidth = 3 / scale;
        context.beginPath();
        context.arc(node.x, node.y, size / 2 + 3, 0, Math.PI * 2);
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
    camera.current = fit(data, new Set(allocatedRef.current), width, height);
    drawRef.current();
  }

  useEffect(() => {
    let gone = false;
    loadTree().then((data) => {
      if (gone) return;
      tree.current = data;
      setStatus("");
      showBuild();
    }).catch((error: unknown) => {
      if (!gone) setStatus(error instanceof Error ? error.message : "The atlas tree could not be loaded.");
    });
    return () => {
      gone = true;
    };
  }, []);

  useEffect(() => {
    if (status) return;
    showBuild();
  }, [status, allocated.join("|")]);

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

  function nodeAt(clientX: number, clientY: number): AtlasNode | null {
    const data = tree.current;
    const element = frame.current;
    if (!data || !element) return null;
    const rect = element.getBoundingClientRect();
    const { scale, x, y } = camera.current;
    const worldX = (clientX - rect.left - x) / scale;
    const worldY = (clientY - rect.top - y) / scale;
    let best: { node: AtlasNode; distance: number } | null = null;
    for (const node of data.nodes) {
      const distance = Math.hypot(node.x - worldX, node.y - worldY);
      if (distance <= atlasNodeSize(node.kind) / 2 + 8 && (!best || distance < best.distance)) best = { node, distance };
    }
    return best?.node ?? null;
  }

  const hovered = hover?.node;
  const label = hovered?.kind === "start" ? "Atlas start" : hovered?.kind === "keystone" ? "Keystone" : hovered?.kind === "notable" ? "Notable" : "Small passive";
  const picked = hovered ? choices.find((choice) => choice.id === hovered.id) : undefined;
  const chosen = hovered && picked ? chosenAtlasChoice(hovered, picked.detail, picked.option) : null;
  const allocatedHere = Boolean(hovered && allocated.includes(hovered.id));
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
        setHover(node ? { node, x: event.clientX, y: event.clientY } : null);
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
        <aside className="hover-card atlas-hover" style={{ left: Math.min(hover.x + 16, window.innerWidth - 380), top: Math.min(hover.y + 16, window.innerHeight - 280), width: 360 }}>
          <p>{hovered.subtree ? `${label} · ${hovered.subtree}` : label}</p>
          <h2>{hovered.name}</h2>
          {hovered.stats.length > 0 && <ul>{hovered.stats.map((line) => <li key={line}>{line}</li>)}</ul>}
          {picked && (picked.option || picked.detail) && (
            <div className="atlas-choice">
              <p>Chosen option</p>
              {picked.option && <strong>{picked.option}</strong>}
              {picked.detail && picked.detail !== picked.option && <p>{picked.detail}</p>}
            </div>
          )}
          {hovered.choices.length > 0 && (
            <ol className="atlas-options">
              {hovered.choices.map((choice, index) => (
                <li key={choice.id} className={chosen?.id === choice.id ? "chosen" : undefined}>
                  <span>{index + 1}</span>
                  {choice.lines.map((line) => <p key={line}>{line}</p>)}
                </li>
              ))}
            </ol>
          )}
          {allocatedHere && hovered.choices.length > 0 && !picked && <p className="atlas-choice-missing">This guide does not say which option to choose.</p>}
        </aside>
      )}
    </div>
  );
}
