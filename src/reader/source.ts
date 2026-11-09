import type { StashSnapshot } from "../core/types.js";

export type ReaderPoll =
  | { state: "closed"; reason?: string }
  | { state: "open"; snapshot: StashSnapshot }
  | { state: "probe"; message: string }
  | { state: "error"; message: string };

export interface StashSource {
  readonly mode: "fixture" | "linux";
  poll(): Promise<ReaderPoll>;
  setOpen?(open: boolean): void;
  alter?(): void;
}
