import assert from "node:assert/strict";
import test from "node:test";
import { describeListing, liveListingIds, liveMessagesFromWire, liveNewIds, parseTradeSearchUrl, splitLiveBurst } from "./liveSearch.js";

test("a trade2 search link keeps the league and the token", () => {
  const link = parseTradeSearchUrl("https://www.pathofexile.com/trade2/search/poe2/Forbidden%20Rites/abc123");
  assert.ok(link);
  assert.equal(link.league, "Forbidden Rites");
  assert.equal(link.token, "abc123");
  assert.equal(link.queryToken, false);
});

test("a long in-game token is the query itself", () => {
  const token = "H4sIAAAAAAAA" + "x".repeat(90);
  const link = parseTradeSearchUrl(`https://www.pathofexile.com/trade2/search/poe2/Forbidden%20Rites/${token}`);
  assert.ok(link);
  assert.equal(link.queryToken, true);
});

test("a fetched listing keeps the item, the price, and the travel token", () => {
  const listing = describeListing({
    item: { name: "Djinn Barya", typeLine: "Djinn Barya" },
    listing: { price: { amount: 12, currency: "exalted" }, hideout_token: "jwt" },
  });
  assert.deepEqual(listing, { name: "Djinn Barya", price: "12 exalted", token: "jwt", ilvl: null, lines: [] });
});

test("missing item label returns null", () => {
  assert.equal(describeListing({ listing: { price: { amount: 1, currency: "chaos" } } }), null);
});

test("a live page link is the same search", () => {
  const plain = "https://www.pathofexile.com/trade2/search/poe2/Forbidden%20Rites/abc123";
  const live = `${plain}/live`;
  assert.deepEqual(parseTradeSearchUrl(plain), parseTradeSearchUrl(live));
});

test("trade2 listing prices can use a type field", () => {
  const listing = describeListing({
    item: { name: "Tabula", typeLine: "Simple Robe" },
    listing: { price: { amount: 2, type: "exalted" }, hideout_token: "jwt" },
  });
  assert.deepEqual(listing, { name: "Tabula · Simple Robe", price: "2 exalted", token: "jwt", ilvl: null, lines: [] });
});

test("a live socket only contributes its new ids", () => {
  assert.deepEqual(liveNewIds({ new: ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"] }), ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"]);
  assert.deepEqual(liveNewIds({ result: "search-token", count: 4 }), []);
});

test("fetched listings keep mods and item level", () => {
  const listing = describeListing({
    item: {
      name: "Djinn Barya",
      typeLine: "Djinn Barya",
      ilvl: 81,
      properties: [{ name: "Stack Size: %", values: [["1/10", 0]] }],
      implicitMods: ["Used as a sacrifice"],
      explicitMods: ["+20% to all Resistances"],
    },
    listing: { price: { amount: 5, currency: "divine" }, hideout_token: "tok" },
  });
  assert.deepEqual(listing, {
    name: "Djinn Barya",
    price: "5 divine",
    token: "tok",
    ilvl: 81,
    lines: ["Stack Size: 1/10", "Used as a sacrifice", "+20% to all Resistances"],
  });
});

test("live websocket messages use the new id list", () => {
  assert.deepEqual(liveListingIds({ new: ["a", "b"] }), ["a", "b"]);
  assert.deepEqual(liveListingIds({ New: ["c"] }), ["c"]);
  assert.deepEqual(liveListingIds({ result: [{ id: "x" }, { id: "y" }] }), ["x", "y"]);
  assert.deepEqual(liveListingIds({ new: "solo" }), ["solo"]);
  assert.deepEqual(liveListingIds(["z"]), ["z"]);
});

test("live wire text can include noise before json", () => {
  const messages = liveMessagesFromWire('3{"new":["id1"]}');
  assert.equal(messages.length, 1);
  assert.deepEqual(liveListingIds(messages[0]), ["id1"]);
});

test("listings without a price still show the item", () => {
  const listing = describeListing({
    item: { name: "Rare Waystone", typeLine: "Waystone (Tier 15)" },
    listing: { hideout_token: "tok" },
  });
  assert.deepEqual(listing, { name: "Rare Waystone · Waystone (Tier 15)", price: "—", token: "tok", ilvl: null, lines: [] });
});

test("a live new frame can name one id", () => {
  assert.deepEqual(liveNewIds({ new: "solo" }), ["solo"]);
  assert.deepEqual(liveNewIds(["a", "b"]), ["a", "b"]);
  assert.deepEqual(liveNewIds({ result: ["old"], count: 1 }), ["old"]);
  assert.deepEqual(liveNewIds({ result: "abc123", count: 8 }), []);
  assert.deepEqual(liveNewIds({ result: "a".repeat(64), count: 1 }), ["a".repeat(64)]);
});

test("a fetch limit keeps the overflow as listing ids", () => {
  const seen = new Set<string>();
  const burst = splitLiveBurst(["a", "b", "c", "d", "e", "f", "g", "a"], seen, 0, 5);
  assert.deepEqual(burst.auto, ["a", "b", "c", "d", "e"]);
  assert.deepEqual(burst.held, ["f", "g"]);
  for (const id of burst.fresh) seen.add(id);
  const again = splitLiveBurst(["e", "f", "h"], seen, 5, 5);
  assert.deepEqual(again.auto, []);
  assert.deepEqual(again.held, ["h"]);
  const afterClear = splitLiveBurst(["i", "j"], seen, 0, 5);
  assert.deepEqual(afterClear.auto, ["i", "j"]);
  assert.deepEqual(afterClear.held, []);
});
