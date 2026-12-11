import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { compilePassiveTree, spriteFrames, type ClassBackdrop, type PassiveTreeData } from "../core/passiveTree.js";

const DATA_URL = "https://raw.githubusercontent.com/grindinggear/poe2-skilltree-export/main/data.json";
const FRAMES_URL = "https://raw.githubusercontent.com/grindinggear/poe2-skilltree-export/main/assets/skills.json";
const SHEET_URL = "https://raw.githubusercontent.com/grindinggear/poe2-skilltree-export/main/assets/skills.webp";
const ASSET_ROOT = "https://raw.githubusercontent.com/grindinggear/poe2-skilltree-export/main/assets";

let memory: PassiveTreeData | null = null;

async function download(url: string): Promise<Buffer> {
  const response = await fetch(url, { headers: { "User-Agent": "Reliquary/1.2 (personal stash ledger)" } });
  if (!response.ok) throw new Error(`The passive tree download failed (${response.status}).`);
  return Buffer.from(await response.arrayBuffer());
}

async function cached(file: string, url: string, force: boolean): Promise<Buffer> {
  if (!force) {
    try {
      return await readFile(file);
    } catch {
      /* download below */
    }
  }
  const body = await download(url);
  await writeFile(file, body);
  return body;
}

/** Downloads the official tree once and keeps it beside the saved guides. */
export async function readPassiveTree(root: string, force = false): Promise<PassiveTreeData> {
  if (memory && !force) return memory;
  const directory = path.join(root, "passive-tree");
  await mkdir(directory, { recursive: true });
  const dataFile = path.join(directory, "data.json");
  const framesFile = path.join(directory, "skills.json");
  const sheetFile = path.join(directory, "skills.webp");
  let data: Buffer;
  let frames: Buffer;
  let sheet: Buffer;
  try {
    [data, frames, sheet] = await Promise.all([
      cached(dataFile, DATA_URL, force),
      cached(framesFile, FRAMES_URL, force),
      cached(sheetFile, SHEET_URL, force),
    ]);
  } catch (error) {
    if (force) {
      try {
        [data, frames, sheet] = await Promise.all([readFile(dataFile), readFile(framesFile), readFile(sheetFile)]);
      } catch {
        throw error;
      }
    } else {
      throw error;
    }
  }
  const compiled = compilePassiveTree(JSON.parse(data.toString("utf8")), JSON.parse(frames.toString("utf8")));
  memory = { ...compiled, sheet: `data:image/webp;base64,${sheet.toString("base64")}` };
  return memory;
}

/** The round portrait drawn behind one class's ascendancy. */
export async function readClassBackdrop(root: string, className: string): Promise<ClassBackdrop | null> {
  const slug = className.trim().toLowerCase().replace(/[^a-z0-9]+/g, "");
  if (!slug) return null;
  const directory = path.join(root, "passive-tree");
  await mkdir(directory, { recursive: true });
  const framesFile = path.join(directory, `background-${slug}.json`);
  const sheetFile = path.join(directory, `background-${slug}.webp`);
  let frames: Buffer;
  let sheet: Buffer;
  try {
    [frames, sheet] = await Promise.all([
      cached(framesFile, `${ASSET_ROOT}/background-${slug}.json`, false),
      cached(sheetFile, `${ASSET_ROOT}/background-${slug}.webp`, false),
    ]);
  } catch {
    return null;
  }
  const parsed = spriteFrames(JSON.parse(frames.toString("utf8")));
  if (!Object.keys(parsed).length) return null;
  return { className: className.trim(), frames: parsed, sheet: `data:image/webp;base64,${sheet.toString("base64")}` };
}

/** The ornamental ring drawn around the class portrait. */
export async function readGroupRing(root: string): Promise<ClassBackdrop | null> {
  const directory = path.join(root, "passive-tree");
  await mkdir(directory, { recursive: true });
  try {
    const [frames, sheet] = await Promise.all([
      cached(path.join(directory, "group-background.json"), `${ASSET_ROOT}/group-background.json`, false),
      cached(path.join(directory, "group-background.webp"), `${ASSET_ROOT}/group-background.webp`, false),
    ]);
    const parsed = spriteFrames(JSON.parse(frames.toString("utf8")));
    if (!parsed["startNode:MainCircle"]) return null;
    return { className: "group", frames: parsed, sheet: `data:image/webp;base64,${sheet.toString("base64")}` };
  } catch {
    return null;
  }
}
