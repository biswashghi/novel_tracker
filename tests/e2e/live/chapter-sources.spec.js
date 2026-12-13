import { test, expect } from "@playwright/test";
import { discover } from "../../../server/chapter-catalog.js";
import { SITES } from "../../../src/sites/index.js";
import { SITE_LAYOUT_FIXTURES } from "./site-layouts.fixtures.js";

// Run the actual cookieless worker from the runner's network. Reader pages
// and their chapter sources can be accessible independently.
for (const site of SITES.filter((candidate) => candidate.newChapters)) {
  test.describe(site.name + " (source)", () => {
    test("public chapter metadata", async () => {
      const sample = SITE_LAYOUT_FIXTURES.find((layout) => layout.site === site.name).novels[0];
      const id = site.newChapters.workId(sample);
      expect(id).toBeTruthy();
      const result = await discover({ site: site.id, work_id: id }, fetch);
      test.skip(["blocked", "network", "http"].includes(result.outcome), result.outcome);
      expect(result.outcome).toBe("ok");
      expect(result.data.recent.at(-1).label).toBeTruthy();
    });
  });
}
