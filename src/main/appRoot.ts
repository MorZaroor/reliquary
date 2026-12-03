import path from "node:path";
import { app } from "electron";

export function appRoot(): string {
  return app.getAppPath();
}

export function distPath(...parts: string[]): string {
  return path.join(appRoot(), "dist", ...parts);
}
