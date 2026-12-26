import type { SavedGuide } from "./types.js";

export const GUIDE_SECTIONS = [
  "Build Overview",
  "Strengths and Weaknesses",
  "Equipment",
  "Skill Gems",
  "Passive Tree",
  "Atlas Tree",
  "Quest Rewards",
  "Diff",
] as const;

export type GearSet = "set1" | "set2" | "set3";

function pathParts(url: URL): string[] {
  return url.pathname.split("/").filter(Boolean);
}

/** Catalog builds live at /poe-2/builds/{slug}. Profile builds live at /poe-2/profile/{author}/builds/{slug}. */
function isGuidePath(parts: string[]): boolean {
  if (parts[0] !== "poe-2") return false;
  if (parts[1] === "builds") return parts.length >= 3;
  return parts[1] === "profile" && Boolean(parts[2]) && parts[3] === "builds" && parts.length >= 5;
}

function buildSlug(parts: string[]): string | null {
  const slug = parts[1] === "profile" ? parts[4] : parts[2];
  if (!slug || slug === "index.html") return null;
  return slug;
}

/** A Mobalytics PoE 2 build page, including a build posted on a profile. Other pages on that site are not guides. */
export function parseGuideUrl(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname !== "mobalytics.gg") return null;
  const parts = pathParts(url);
  if (!isGuidePath(parts) || !buildSlug(parts)) return null;
  return url.toString();
}

/** The build's slug, whether the link is a catalog page or a profile page. */
export function guideSlugFromUrl(url: string): string | null {
  const allowed = parseGuideUrl(url);
  if (!allowed) return null;
  return buildSlug(pathParts(new URL(allowed)));
}

export function guideTitleFromUrl(url: string): string {
  const slug = new URL(url).pathname.split("/").filter(Boolean).pop() ?? "Guide";
  return slug.replace(/-/g, " ");
}

export function guideById(guides: SavedGuide[], id: string | null): SavedGuide | null {
  if (!id) return null;
  return guides.find((guide) => guide.id === id) ?? null;
}

/** The variant the link was pointing at, when the page stored one. */
export function preferredVariantId(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  let found: string | null = null;
  parsed.searchParams.forEach((value, key) => {
    if (found || !key.startsWith("ws-")) return;
    const match = value.match(/activeVariantId,([^,&]+)/);
    if (match?.[1]) found = match[1];
  });
  return found;
}

export interface TextBlock {
  kind: "p" | "h" | "li";
  text: string;
  href?: string | null;
}

export interface GearPiece {
  slot: string;
  set: GearSet | null;
  name: string;
  icon: string | null;
  unique: boolean;
  mods: string[];
  stats: string[];
  runes: string[];
  anointment: string | null;
}

export interface GuideSkill {
  name: string;
  icon: string | null;
  supports: Array<{ name: string; icon: string | null }>;
}

export interface GuideNode {
  name: string;
  kind: string;
  icon: string | null;
  /** What the passive does, copied from the guide site. */
  lines: string[];
}

export interface GuideTree {
  nodes: GuideNode[];
  allocated: number;
  /** Official tree node ids this build has taken. */
  ids?: string[];
}

export interface GuideVariant {
  id: string;
  title: string;
  gearNotes: TextBlock[];
  gearPriority: string[];
  gear: GearPiece[];
  requirements: { str: number; dex: number; int: number } | null;
  skillNotes: TextBlock[];
  skills: GuideSkill[];
  treeNotes: TextBlock[];
  trees: Array<{ label: string; tree: GuideTree }>;
  atlasNotes: TextBlock[];
  atlas: GuideAtlas | null;
  /** A picture of the tree as the guide site drew it, or the file that picture was saved to. */
  treeImage?: string | null;
}

export interface GuideAtlasTree {
  label: string;
  ids: string[];
  nodes: GuideNode[];
}

export interface GuideAtlasChoice {
  id: string;
  name: string;
  option: string;
  detail: string;
}

export interface GuideAtlas {
  trees: GuideAtlasTree[];
  keystones: string[];
  masters: string[];
  /** Option picked on each allocated choice node, when the guide recorded one. */
  choices?: GuideAtlasChoice[];
  /** Node names copied from the guide page, when the tree itself could be read. */
  names?: string[];
}

export interface GuideQuest {
  act: string;
  area: string;
  name: string;
  reward: string;
}

export interface GuideDocument {
  url: string;
  title: string;
  author: string;
  updatedAt: string;
  fetchedAt: string;
  className: string;
  ascendancy: string;
  /** Mobalytics document id, used to ask the site for the game's build file. */
  sourceId?: string;
  overview: TextBlock[];
  strengths: string[];
  weaknesses: string[];
  variants: GuideVariant[];
  quests: GuideQuest[];
  /** Present after a refresh when a previous saved copy existed. */
  diff?: GuideDiff | null;
}

export interface GuideDiffLine {
  kind: "added" | "removed" | "changed";
  path: string;
  before?: string;
  after?: string;
}

export interface GuideDiff {
  comparedAt: string;
  previousFetchedAt: string;
  lines: GuideDiffLine[];
}
