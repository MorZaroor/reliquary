import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { attachAtlasChoices, compileAtlasTree, type AtlasTreeData } from "../core/atlasTree.js";

const DATA_URL = "https://repoe-fork.github.io/poe2/passive_skill_trees/Atlas.json";
const CHOICE_URL = "https://poe2db.tw/data/atlas-skill-tree/1.0/data_us.json";

let memory: AtlasTreeData | null = null;

async function download(url: string): Promise<Buffer> {
  const response = await fetch(url, { headers: { "User-Agent": "Reliquary/1.2 (personal stash ledger)" } });
  if (!response.ok) throw new Error(`The atlas tree download failed (${response.status}).`);
  return Buffer.from(await response.arrayBuffer());
}

async function cached(file: string, url: string, force: boolean): Promise<Buffer | null> {
  try {
    if (!force) return await readFile(file);
  } catch {
    /* download below */
  }
  try {
    const body = await download(url);
    await writeFile(file, body);
    return body;
  } catch (error) {
    try {
      return await readFile(file);
    } catch {
      if (force) throw error;
      return null;
    }
  }
}

/** Downloads the atlas tree once and keeps it beside the saved guides. */
export async function readAtlasTree(root: string, force = false): Promise<AtlasTreeData> {
  if (memory && !force) return memory;
  const directory = path.join(root, "atlas-tree");
  await mkdir(directory, { recursive: true });
  const file = path.join(directory, "Atlas.json");
  const choiceFile = path.join(directory, "choices.json");
  const body = await cached(file, DATA_URL, force);
  if (!body) throw new Error("The atlas tree could not be loaded.");
  const choices = await cached(choiceFile, CHOICE_URL, force);
  memory = compileAtlasTree(JSON.parse(body.toString("utf8")));
  if (choices) attachAtlasChoices(memory, JSON.parse(choices.toString("utf8")));
  return memory;
}
