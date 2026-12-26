import { BrowserWindow, session } from "electron";
import { parseGuideUrl, type GuideDocument, type GuideVariant } from "../core/guides.js";
import { parseMobalyticsDocument } from "../core/mobalytics.js";

const EXTRACT = `(() => {
  const queries = window.__PRELOADED_STATE__ && window.__PRELOADED_STATE__.poe2State && window.__PRELOADED_STATE__.poe2State.apollo && window.__PRELOADED_STATE__.poe2State.apollo.graphqlV2 && window.__PRELOADED_STATE__.poe2State.apollo.graphqlV2.queries;
  if (!queries) return null;
  for (const entry of Object.values(queries)) {
    const data = entry && entry.state && entry.state.data;
    const documents = data && data[0] && data[0].game && data[0].game.documents;
    if (!documents) continue;
    const bySlug = documents.userGeneratedDocumentBySlug && documents.userGeneratedDocumentBySlug.data;
    const byName = documents.userGeneratedDocumentBySlugifiedName && documents.userGeneratedDocumentBySlugifiedName.data;
    if (bySlug || byName) return bySlug || byName;
  }
  return null;
})()`;

const TREE_READY = `Boolean([...document.querySelectorAll("h2")].find((el) => el.textContent.trim() === "Passive Tree"))`;

const OPEN_TREE = `(() => {
  const heading = [...document.querySelectorAll("h2")].find((el) => el.textContent.trim() === "Passive Tree");
  if (!heading) return document.querySelector("canvas") ? "canvas" : "no-heading";
  heading.scrollIntoView({ block: "center" });
  const buttons = [...document.querySelectorAll("button")].filter((entry) => entry.textContent.includes("Focus") && !entry.textContent.includes("Exit"));
  const distance = (button) => {
    let node = button.parentElement;
    for (let i = 0; i < 14 && node; i += 1) {
      if (node.contains(heading)) return i;
      node = node.parentElement;
    }
    return 99;
  };
  const button = buttons.sort((a, b) => distance(a) - distance(b))[0];
  if (!button || distance(button) > 12) return "no-button";
  button.click();
  return "clicked";
})()`;

function treeRectScript(title: string): string {
  return `(() => {
    const tabs = [...document.querySelectorAll('[role="tab"]')].filter((tab) => tab.textContent.trim() === ${JSON.stringify(title)});
    const tab = tabs[tabs.length - 1];
    if (tab) tab.click();
    const canvas = document.querySelector("canvas");
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    return { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
  })()`;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function copyNodeLines(win: BrowserWindow, variant: GuideVariant): Promise<void> {
  const expected = variant.trees.flatMap((tree) => tree.tree.nodes.map((node) => node.name));
  if (!expected.length) return;
  let rows: Array<{ name: string; lines: string[] }> = [];
  for (let attempt = 0; attempt < 10; attempt += 1) {
    rows = await win.webContents.executeJavaScript(NODE_LINES, true) as Array<{ name: string; lines: string[] }>;
    if (rows.some((row) => row.name === expected[0] && row.lines.length > 0)) break;
    await delay(250);
  }
  const byName = new Map(rows.map((row) => [row.name, row.lines]));
  for (const tree of variant.trees) {
    for (const node of tree.tree.nodes) {
      const lines = byName.get(node.name);
      if (lines && lines.length) node.lines = lines;
    }
  }
}

const NODE_LINES = `(() => {
  const host = document.querySelector("[data-priority-slug]");
  if (!host) return [];
  const key = Object.keys(host).find((name) => name.startsWith("__reactFiber"));
  let fiber = key ? host[key] : null;
  let data = null;
  const lists = [];
  for (let i = 0; i < 40 && fiber; i += 1) {
    const props = fiber.memoizedProps || {};
    if (props.passiveTreeData) data = props.passiveTreeData;
    for (const name of ["classSkillList", "ascendancySkillList", "ascendanceSkillList"]) {
      if (Array.isArray(props[name]) && props[name].length) lists.push(props[name]);
    }
    fiber = fiber.return;
  }
  const dict = (data && data.passiveSkillsDict) || {};
  const textLines = (value) => (Array.isArray(value) ? value : []).flatMap((line) => String(line).split("\\n")).map((line) => line.replace(/^[\\u2022\\s]+/, "").trim()).filter(Boolean);
  const seen = new Set();
  const rows = [];
  for (const list of lists) {
    for (const item of list) {
      const name = item && item.name;
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const skill = dict[item.passiveSlug] || dict[item.description];
      let lines = textLines(skill && skill.bakedDescriptions);
      if (!lines.length && skill && skill.multipleChoice) {
        lines = Object.values(dict).filter((entry) => entry && entry.multipleChoiceOption && String(entry.slug || "").startsWith(skill.slug)).flatMap((entry) => {
          const text = textLines(entry.bakedDescriptions).join(" ");
          return text ? [entry.name + ": " + text] : [];
        });
      }
      rows.push({ name, lines });
    }
  }
  return rows;
})()`;

/** Opens the site's tree so each variant's priority text can be copied. The tree itself is drawn from official data. */
async function copyTrees(win: BrowserWindow, document: GuideDocument): Promise<void> {
  win.setBounds({ x: 0, y: 0, width: 1280, height: 800 });
  win.show();
  for (let attempt = 0; attempt < 25; attempt += 1) {
    if (await win.webContents.executeJavaScript(TREE_READY)) break;
    await delay(400);
  }
  const opened = await win.webContents.executeJavaScript(OPEN_TREE, true);
  if (opened !== "clicked" && opened !== "canvas") return;
  for (const variant of document.variants) {
    if (win.isDestroyed()) return;
    await win.webContents.executeJavaScript(treeRectScript(variant.title), true);
    await delay(400);
    await copyNodeLines(win, variant);
  }
}

const ATLAS_READY = `Boolean([...document.querySelectorAll("h2")].find((el) => el.textContent.trim() === "Atlas Tree"))`;

const ATLAS_NODES = `(() => {
  const heading = [...document.querySelectorAll("h2")].find((el) => el.textContent.trim() === "Atlas Tree");
  const section = heading && (heading.closest("section") || heading.parentElement);
  if (!section) return [];
  const names = [];
  const seen = new Set();
  for (const node of section.querySelectorAll("[aria-label], img[alt], [role='presentation']")) {
    const name = (node.getAttribute("aria-label") || node.getAttribute("alt") || node.textContent || "").trim();
    if (!name || name.length > 80 || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
})()`;

async function copyAtlas(win: BrowserWindow, document: GuideDocument): Promise<void> {
  if (!document.variants.some((variant) => variant.atlas)) return;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (await win.webContents.executeJavaScript(ATLAS_READY)) break;
    await delay(300);
  }
  await win.webContents.executeJavaScript(`(() => {
    const heading = [...document.querySelectorAll("h2")].find((el) => el.textContent.trim() === "Atlas Tree");
    heading && heading.scrollIntoView({ block: "center" });
  })()`, true);
  await delay(600);
  for (const variant of document.variants) {
    if (!variant.atlas || win.isDestroyed()) continue;
    await win.webContents.executeJavaScript(treeRectScript(variant.title), true);
    await delay(400);
    const names = await win.webContents.executeJavaScript(ATLAS_NODES, true) as string[];
    if (names.length) variant.atlas.names = names;
  }
}

/** Reads the build document once. The window is only shown if the site asks for a check. */
export function fetchGuideDocument(url: string, parent: BrowserWindow | null): Promise<GuideDocument> {
  const allowed = parseGuideUrl(url);
  if (!allowed) return Promise.reject(new Error("Paste a mobalytics.gg PoE 2 build link."));
  const win = new BrowserWindow({
    parent: parent ?? undefined,
    show: false,
    width: 1440,
    height: 1000,
    skipTaskbar: true,
    title: "Reliquary",
    backgroundColor: "#16130f",
    webPreferences: {
      partition: "persist:reliquary-guides",
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  session.fromPartition("persist:reliquary-guides").setUserAgent("Mozilla/5.0 Reliquary/1.1");
  return new Promise((resolve, reject) => {
    let settled = false;
    let capturing = false;
    const finish = (error?: Error, document?: GuideDocument) => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      clearTimeout(limit);
      if (!win.isDestroyed()) win.close();
      if (error) reject(error);
      else if (document) resolve(document);
    };
    const pull = async () => {
      if (win.isDestroyed() || settled) return;
      const title = win.webContents.getTitle();
      if (/just a moment|checking your browser|attention required/i.test(title)) {
        if (!win.isVisible()) {
          win.setBounds({ x: 80, y: 40, width: 1100, height: 800 });
          win.show();
        }
        return;
      }
      try {
        const raw = await win.webContents.executeJavaScript(EXTRACT, true);
        if (!raw) return;
        const document = parseMobalyticsDocument(raw, allowed, new Date().toISOString());
        if (!document || (!document.variants.length && !document.overview.length)) return;
        capturing = true;
        clearInterval(timer);
        try {
          await Promise.race([copyTrees(win, document), delay(40000)]);
        } catch {
          // The written guide is still useful without the tree picture.
        }
        try {
          await Promise.race([copyAtlas(win, document), delay(20000)]);
        } catch {
          // Allocated atlas ids are still useful without the node names.
        }
        finish(undefined, document);
      } catch {
        // The page is still loading.
      }
    };
    const timer = setInterval(() => void pull(), 700);
    const limit = setTimeout(() => {
      if (capturing) return;
      finish(new Error(win.isVisible() ? "The guide site asked for a check and it was not finished." : "The guide did not load."));
    }, 45000);
    win.webContents.on("did-fail-load", (_event, code, description, _validated, isMainFrame) => {
      if (isMainFrame && code !== -3) finish(new Error(description || "The guide did not load."));
    });
    void win.loadURL(allowed);
  });
}
