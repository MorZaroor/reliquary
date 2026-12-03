import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const root = process.cwd();
const out = path.join(root, "release", "Reliquary");
const electronDist = path.join(root, "node_modules", "electron", "dist");
const reader = path.join(root, "native", "reader", "reliquary-reader");

if (!existsSync(electronDist)) {
  throw new Error("Electron is not installed. Run npm install first.");
}
if (!existsSync(reader)) {
  throw new Error("The scanner binary is missing. Build native/reader/reliquary-reader first.");
}

const built = spawnSync("npm", ["run", "build"], { cwd: root, stdio: "inherit" });
if (built.status !== 0) process.exit(built.status ?? 1);

rmSync(out, { recursive: true, force: true });
cpSync(electronDist, out, { recursive: true, verbatimSymlinks: true });
const appDir = path.join(out, "resources", "app");
mkdirSync(path.join(appDir, "native", "reader"), { recursive: true });
cpSync(path.join(root, "dist"), path.join(appDir, "dist"), { recursive: true });
cpSync(path.join(root, "node_modules", "sql.js"), path.join(appDir, "node_modules", "sql.js"), { recursive: true });
cpSync(path.join(root, "node_modules", "ws"), path.join(appDir, "node_modules", "ws"), { recursive: true });
cpSync(reader, path.join(appDir, "native", "reader", "reliquary-reader"));
chmodSync(path.join(appDir, "native", "reader", "reliquary-reader"), 0o755);
writeFileSync(
  path.join(appDir, "package.json"),
  JSON.stringify({ name: "reliquary", productName: "Reliquary", version: JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version, main: "dist/main.cjs" }, null, 2),
);

const binary = path.join(out, "reliquary");
if (existsSync(path.join(out, "electron"))) {
  rmSync(binary, { force: true });
  cpSync(path.join(out, "electron"), binary);
  chmodSync(binary, 0o755);
}

const desktop = `[Desktop Entry]
Type=Application
Name=Reliquary
Comment=Personal Path of Exile 2 stash ledger
Exec=${binary}
Path=${out}
Terminal=false
Categories=Utility;
StartupWMClass=reliquary
`;
const menuDir = path.join(homedir(), ".local", "share", "applications");
mkdirSync(menuDir, { recursive: true });
writeFileSync(path.join(menuDir, "reliquary.desktop"), desktop);
const desktopDir = path.join(homedir(), "Desktop");
if (existsSync(desktopDir)) writeFileSync(path.join(desktopDir, "Reliquary.desktop"), desktop);

console.log(binary);
