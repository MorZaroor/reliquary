import assert from "node:assert/strict";
import test from "node:test";
import { guideSlugFromUrl, guideTitleFromUrl, parseGuideUrl } from "./guides.js";

test("a mobalytics build link is kept, including its variant", () => {
  const url = parseGuideUrl(
    "https://mobalytics.gg/poe-2/builds/deadrabbit-grenades-gemling-league-starter?weaponSet=set1&ws-ngf5=activeVariantId%2C4",
  );
  assert.equal(
    url,
    "https://mobalytics.gg/poe-2/builds/deadrabbit-grenades-gemling-league-starter?weaponSet=set1&ws-ngf5=activeVariantId%2C4",
  );
  assert.equal(guideSlugFromUrl(url!), "deadrabbit-grenades-gemling-league-starter");
});

test("a profile build link is kept", () => {
  const raw = "https://mobalytics.gg/poe-2/profile/ulfhednar/builds/1-0-ulf-s-duelist-league-starter?weaponSet=set1";
  const url = parseGuideUrl(raw);
  assert.equal(url, raw);
  assert.equal(guideSlugFromUrl(raw), "1-0-ulf-s-duelist-league-starter");
});

test("anything that is not a poe 2 build page is refused", () => {
  assert.equal(parseGuideUrl("https://mobalytics.gg/poe-2/builds"), null);
  assert.equal(parseGuideUrl("https://mobalytics.gg/poe-2/tier-list"), null);
  assert.equal(parseGuideUrl("https://mobalytics.gg/poe-2/profile/ulfhednar"), null);
  assert.equal(parseGuideUrl("https://mobalytics.gg/poe-2/profile/ulfhednar/builds"), null);
  assert.equal(parseGuideUrl("https://example.com/poe-2/builds/some-build"), null);
  assert.equal(parseGuideUrl("not a link"), null);
});

test("the tab title comes from the build slug", () => {
  assert.equal(
    guideTitleFromUrl("https://mobalytics.gg/poe-2/builds/deadrabbit-grenades-gemling-league-starter"),
    "deadrabbit grenades gemling league starter",
  );
});
