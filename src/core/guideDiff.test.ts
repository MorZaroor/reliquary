import assert from "node:assert/strict";
import test from "node:test";
import { diffGuides } from "./guideDiff.js";
import type { GuideDocument } from "./guides.js";

function guide(title: string, overview: string): GuideDocument {
  return {
    url: "https://mobalytics.gg/poe-2/builds/example",
    title,
    author: "Ulf",
    updatedAt: "2026-12-01T00:00:00.000Z",
    fetchedAt: "2026-12-20T00:00:00.000Z",
    className: "Warrior",
    ascendancy: "Titan",
    overview: [{ kind: "p", text: overview }],
    strengths: [],
    weaknesses: [],
    variants: [],
    quests: [],
  };
}

test("a refresh diff lists the fields that changed", () => {
  const diff = diffGuides(guide("Old", "First copy"), guide("New", "Second copy"));
  assert.equal(diff.lines.some((line) => line.path === "Title" && line.after === "New"), true);
  assert.equal(diff.lines.some((line) => line.path === "Overview" && line.before === "First copy"), true);
});
