import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { buildFileName, prepareBuildFile, type SavedBuild } from "../core/buildFile.js";
import { parseGuideUrl, type GuideDocument } from "../core/guides.js";
import { readGuide, rememberGuideSource } from "./guideStore.js";

const ENDPOINT = "https://mobalytics.gg/api/poe-2/v1/graphql/query";
const GAME_TAIL = ["pfx", "drive_c", "users", "steamuser", "Documents", "My Games", "Path of Exile 2"];

const BY_SLUG = `query($input: Poe2UserGeneratedDocumentInputBySlug!) {
  poe2 { documents { userGeneratedDocumentBySlug(input: $input) { error data { id } } } }
}`;

const EXPORT = `query($input: Poe2UserGeneratedDocumentInputById!, $variantId: String!) {
  poe2 { documents { userGeneratedDocumentById(input: $input) { error errorMessage data { exportToGame(variantId: $variantId) } } } }
}`;

function plannerDir(): string {
  const home = homedir();
  const roots = [
    path.join(home, ".local/share/Steam/steamapps/compatdata"),
    path.join(home, ".steam/steam/steamapps/compatdata"),
    path.join(home, ".steam/debian-installation/steamapps/compatdata"),
  ];
  const games: string[] = [];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const game = path.join(root, entry.name, ...GAME_TAIL);
      if (existsSync(game)) games.push(game);
    }
  }
  const ready = games
    .map((game) => path.join(game, "BuildPlanner"))
    .find((dir) => existsSync(dir) && readdirSync(dir).some((name) => name.endsWith(".build")));
  const game = ready ? path.dirname(ready) : games[0];
  if (!game) throw new Error("Path of Exile 2's build folder was not found.");
  const dir = path.join(game, "BuildPlanner");
  mkdirSync(dir, { recursive: true });
  return dir;
}

function guideSlug(url: string): string {
  const allowed = parseGuideUrl(url);
  if (!allowed) throw new Error("This guide has no build to save.");
  const slug = new URL(allowed).pathname.split("/").filter(Boolean)[2];
  if (!slug) throw new Error("This guide has no build to save.");
  return slug;
}

async function ask(query: string, variables: unknown): Promise<unknown> {
  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "User-Agent": "Reliquary/1.1 (personal stash ledger)",
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!response.ok) throw new Error("The guide site did not return the build file.");
  const body = await response.json() as { data?: unknown; errors?: Array<{ message?: string }> };
  if (body.errors?.length) throw new Error(body.errors[0]?.message || "The guide site did not return the build file.");
  return body.data;
}

async function sourceId(root: string, guideId: string, document: GuideDocument): Promise<string> {
  if (document.sourceId) return document.sourceId;
  const data = await ask(BY_SLUG, { input: { slug: guideSlug(document.url), type: "builds" } }) as {
    poe2?: { documents?: { userGeneratedDocumentBySlug?: { data?: { id?: string } } } };
  };
  const id = data.poe2?.documents?.userGeneratedDocumentBySlug?.data?.id ?? "";
  if (!id) throw new Error("The guide site did not return the build file.");
  rememberGuideSource(root, guideId, id);
  return id;
}

/** Writes the variant you are looking at into the game's BuildPlanner folder. */
export async function saveGuideBuild(root: string, guideId: string, variantId: string): Promise<SavedBuild> {
  const document = readGuide(root, guideId);
  if (!document) throw new Error("Save the guide before sending it to the game.");
  const variant = document.variants.find((entry) => entry.id === variantId) ?? document.variants[0];
  if (!variant) throw new Error("This guide has no variant to save.");
  const id = await sourceId(root, guideId, document);
  const data = await ask(EXPORT, { input: { id }, variantId: variant.id }) as {
    poe2?: { documents?: { userGeneratedDocumentById?: { errorMessage?: string | null; data?: { exportToGame?: string } } } };
  };
  const row = data.poe2?.documents?.userGeneratedDocumentById;
  const raw = row?.data?.exportToGame;
  if (!raw) throw new Error(row?.errorMessage || "The guide site did not return the build file.");
  const link = (() => {
    try {
      const url = new URL(document.url);
      url.search = "";
      url.hash = "";
      return url.toString();
    } catch {
      return document.url;
    }
  })();
  const prepared = prepareBuildFile(raw, {
    name: `${variant.title} - ${document.title}`,
    author: document.author,
    link,
  });
  const file = path.join(plannerDir(), buildFileName(prepared.name));
  writeFileSync(file, prepared.json);
  return { name: prepared.name, file };
}
