import { buildFixture } from "../core/fixture.js";
import type { StashSource } from "./source.js";

export class FixtureSource implements StashSource {
  readonly mode = "fixture" as const;
  private open = false;
  private revision = 0;

  constructor(private league: () => string) {}

  setOpen(open: boolean): void {
    this.open = open;
  }

  alter(): void {
    this.revision += 1;
  }

  async poll() {
    if (!this.open) return { state: "closed" as const, reason: "stash_not_open" };
    return { state: "open" as const, snapshot: buildFixture(this.revision, this.league()) };
  }

  async pollInventory() {
    return {
      state: "probe" as const,
      message: "Inventory reads need the live game scanner.",
    };
  }
}
