import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { compilePassiveTree, type PassiveTreeData } from "../core/passiveTree.js";

const DATA_URL = "https://raw.githubusercontent.com/grindinggear/poe2-skilltree-export/main/data.json";
const FRAMES_URL = "https://raw.githubusercontent.com/grindinggear/poe2-skilltree-export/main/assets/skills.json";
const SHEET_URL = "https://raw.githubusercontent.com/grindinggear/poe2-skilltree-export/main/assets/skills.webp";

let memory: PassiveTreeData | null = null;

async function download(url: string): Promise<Buffer> {
  const response = await fetch(url, { headers: { "User-Agent": "Reliquary/1.1 (personal stash ledger)" } });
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
