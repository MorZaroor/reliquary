import assert from "node:assert/strict";
import test from "node:test";
import { visibleRange } from "./virtualRows.js";

test("a long economy list only keeps the rows around the viewport", () => {
  assert.deepEqual(visibleRange(0, 440, 44, 1536, 8), { start: 0, end: 18 });
  assert.deepEqual(visibleRange(4400, 440, 44, 1536, 8), { start: 92, end: 118 });
  assert.deepEqual(visibleRange(0, 440, 44, 12, 8), { start: 0, end: 12 });
});
