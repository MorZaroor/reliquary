/** Turns a guide export into the .build file Path of Exile 2 reads. */

export interface SavedBuild {
  name: string;
  file: string;
}

export function buildFileName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|]/g, "").replace(/\s+/g, " ").trim().slice(0, 80).trim();
  const base = cleaned || "Reliquary build";
  return base.toLowerCase().endsWith(".build") ? base : `${base}.build`;
}

/** Fills in the author and link when the site's export left them out. */
export function prepareBuildFile(raw: string, details: { name: string; author: string; link: string }): { name: string; json: string } {
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("The build file was not valid.");
  const file = parsed as Record<string, unknown>;
  if (typeof file.name !== "string" || !file.name.trim()) file.name = details.name;
  if (typeof file.author !== "string" || !file.author.trim()) file.author = details.author;
  if (typeof file.link !== "string" || !file.link.trim()) file.link = details.link;
  const name = String(file.name);
  return { name, json: JSON.stringify(file) };
}
