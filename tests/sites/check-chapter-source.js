import test from "node:test";
import assert from "node:assert/strict";

// Always prove the unmodified source is readable before testing its rejection.
export function checkChapterSource(name, chapters, source, workId, invalid) {
  const url = workId === undefined ? undefined : chapters.buildUrl(workId);
  test(name + " reads the complete index", () => {
    assert.equal(chapters.parse(source, url).length, 2);
  });
  for (const [reason, change] of invalid) {
    test(name + " rejects " + reason, () => {
      const changed = change(source);
      assert.notEqual(changed, source, "fixture transformation must change the response");
      assert.deepEqual(chapters.parse(changed, url), []);
    });
  }
}
