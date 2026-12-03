import type { SavedGuide } from "./types.js";

export const GUIDE_SECTIONS = [
  "Build Overview",
  "Strengths and Weaknesses",
  "Equipment",
  "Skill Gems",
  "Passive Tree",
  "Quest Rewards",
] as const;

/** A Mobalytics PoE 2 build page. Other pages on that site are not guides. */
export function parseGuideUrl(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname !== "mobalytics.gg") return null;
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length < 3 || parts[0] !== "poe-2" || parts[1] !== "builds") return null;
  if (!parts[2] || parts[2] === "index.html") return null;
  return url.toString();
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
  set: "set1" | "set2" | null;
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
  /** A picture of the tree as the guide site drew it, or the file that picture was saved to. */
  treeImage?: string | null;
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
}
