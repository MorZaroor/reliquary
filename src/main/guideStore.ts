import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { GuideDocument } from "../core/guides.js";

function safeId(id: string): string {
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(id)) throw new Error("That guide could not be saved.");
  return id;
}

export function guideFile(root: string, id: string): string {
  return path.join(root, "guides", `${safeId(id)}.json`);
}

function treeDir(root: string, id: string): string {
  return path.join(root, "guides", safeId(id));
}

function storeTreeImage(root: string, guideId: string, variantId: string, image: string | null): string | null {
  if (!image) return null;
  if (!image.startsWith("data:image")) return image;
  const encoded = image.slice(image.indexOf(",") + 1);
  const name = `tree-${variantId.replace(/[^a-zA-Z0-9-]/g, "")}.png`;
  const dir = treeDir(root, guideId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, name), Buffer.from(encoded, "base64"));
  return name;
}

function previousFile(root: string, id: string): string {
  return path.join(root, "guides", `${safeId(id)}.prev.json`);
}

export function writeGuide(root: string, id: string, document: GuideDocument): void {
  const file = guideFile(root, id);
  mkdirSync(path.dirname(file), { recursive: true });
  if (existsSync(file)) writeFileSync(previousFile(root, id), readFileSync(file));
  const stored: GuideDocument = {
    ...document,
    variants: document.variants.map((variant) => ({
      ...variant,
      treeImage: storeTreeImage(root, id, variant.id, variant.treeImage ?? null),
    })),
  };
  writeFileSync(file, JSON.stringify(stored));
}

export function readGuide(root: string, id: string): GuideDocument | null {
  const file = guideFile(root, id);
  if (!existsSync(file)) return null;
  const document = JSON.parse(readFileSync(file, "utf8")) as GuideDocument;
  for (const variant of document.variants) {
    const image = variant.treeImage;
    if (!image || image.startsWith("data:")) continue;
    const picture = path.join(treeDir(root, id), image);
    variant.treeImage = existsSync(picture) ? `data:image/png;base64,${readFileSync(picture).toString("base64")}` : null;
  }
  return document;
}

/** Remembers the site id without rewriting the guide's pictures. */
export function rememberGuideSource(root: string, id: string, sourceId: string): void {
  const file = guideFile(root, id);
  if (!existsSync(file) || !sourceId) return;
  const document = JSON.parse(readFileSync(file, "utf8")) as GuideDocument;
  if (document.sourceId === sourceId) return;
  document.sourceId = sourceId;
  writeFileSync(file, JSON.stringify(document));
}

export function readPreviousGuide(root: string, id: string): GuideDocument | null {
  const file = previousFile(root, id);
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, "utf8")) as GuideDocument;
}

export function deleteGuide(root: string, id: string): void {
  const file = guideFile(root, id);
  if (existsSync(file)) rmSync(file);
  const previous = previousFile(root, id);
  if (existsSync(previous)) rmSync(previous);
  const dir = treeDir(root, id);
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
}
