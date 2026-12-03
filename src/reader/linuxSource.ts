import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { withPriceKey } from "../core/fingerprint.js";
import type { StashSnapshot } from "../core/types.js";
import type { InventoryPoll, ReaderPoll, StashSource } from "./source.js";

export class LinuxReaderSource implements StashSource {
  readonly mode = "linux" as const;

  constructor(private readonly binary: string) {}

  async pollInventory(areaOnly = false): Promise<InventoryPoll> {
    if (!existsSync(this.binary)) {
      return { state: "error", message: "The read-only scanner is not built yet. On SteamOS run: gcc -O2 -Wall -Wextra -std=c11 -o reliquary-reader reader.c" };
    }
    const output = await run(this.binary, [areaOnly ? "--area" : "--inventory", "--once"], 25000);
    if (!output.trim()) return { state: "error", message: "The scanner exited without a result." };
    const line = output.trim().split("\n").at(-1) ?? "";
    try {
      const parsed = JSON.parse(line) as InventoryPoll & { state: InventoryPoll["state"] | "area"; snapshot?: StashSnapshot };
      if (parsed.state === "area") {
        const inMap = typeof parsed.inMap === "boolean" ? parsed.inMap : null;
        return { state: "inventory", stashUiOpen: false, inMap, snapshot: null };
      }
      if (parsed.state === "inventory") {
        const snapshot = parsed.snapshot
          ? {
              ...parsed.snapshot,
              items: parsed.snapshot.items.map((item) => withPriceKey(item)),
            }
          : null;
        const inMap = typeof parsed.inMap === "boolean" ? parsed.inMap : null;
        return { state: "inventory", stashUiOpen: Boolean(parsed.stashUiOpen), inMap, snapshot };
      }
      if (parsed.state === "closed" || parsed.state === "probe" || parsed.state === "error") return parsed;
      return { state: "error", message: "The scanner returned a result Reliquary does not understand." };
    } catch {
      return { state: "error", message: "The scanner returned invalid data." };
    }
  }

  async poll(): Promise<ReaderPoll> {
    if (!existsSync(this.binary)) {
      return {
        state: "error",
        message: "The read-only scanner is not built yet. On SteamOS run: gcc -O2 -Wall -Wextra -std=c11 -o reliquary-reader reader.c",
      };
    }
    const output = await run(this.binary, ["--once"], 25000);
    if (!output.trim()) return { state: "error", message: "The scanner exited without a result." };
    const line = output.trim().split("\n").at(-1) ?? "";
    try {
      const parsed = JSON.parse(line) as ReaderPoll & { snapshot?: StashSnapshot };
      if (parsed.state === "open" && parsed.snapshot) {
        return {
          state: "open",
          snapshot: {
            ...parsed.snapshot,
            items: parsed.snapshot.items.map((item) => withPriceKey(item)),
          },
        };
      }
      if (parsed.state === "closed" || parsed.state === "probe" || parsed.state === "error") return parsed;
      return { state: "error", message: "The scanner returned a result Reliquary does not understand." };
    } catch {
      return { state: "error", message: "The scanner returned invalid data." };
    }
  }
}

function run(command: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Scanner timed out"));
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", () => {
      clearTimeout(timer);
      resolve(stdout || stderr);
    });
  });
}
