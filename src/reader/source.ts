import type { StashSnapshot } from "../core/types.js";

export type ReaderPoll =
  | { state: "closed"; reason?: string }
  | { state: "open"; snapshot: StashSnapshot }
  | { state: "probe"; message: string }
  | { state: "error"; message: string };

export type InventoryPoll =
  | { state: "closed"; reason?: string }
  | { state: "inventory"; stashUiOpen: boolean; inMap: boolean | null; snapshot: StashSnapshot | null }
  | { state: "probe"; message: string }
  | { state: "error"; message: string };

export interface StashSource {
  readonly mode: "fixture" | "linux";
  poll(): Promise<ReaderPoll>;
  pollInventory?(areaOnly?: boolean): Promise<InventoryPoll>;
  setOpen?(open: boolean): void;
  alter?(): void;
}
