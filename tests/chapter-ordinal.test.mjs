import test from "node:test";
import assert from "node:assert/strict";
import { parseChapterOrdinal } from "../src/lib/chapter-ordinal.js";
import { applyMutation, createSyncState, libraryChecksum, materializeNovel } from "../src/lib/sync-core.js";

// From the nightly site-layout fixtures, plus the cases a wrong rule would get wrong.
const CASES = [
  ["Chapter 883: 0881 Finished?", "https://m.webnovel.com/book/x_1/0881-finished_2", { chapter: 883 }],
  ["Chapter 1206: Invading Groups [2].", "https://readnovelfull.com/the-golem-mage/chapter-1206-invading-groups-2.html", { chapter: 1206 }],
  ["Chapter 1 - 1: Nightmare Begins", "https://novelfire.net/book/shadow-slave/chapter-1", { chapter: 1 }],
  ["Chapter 0 - Magic Cube", "https://www.wuxiaworld.com/novel/martial-world/mw-chapter-0", { chapter: 0 }],
  ["Book 1, Chapter 1 – Early Morning at a Township", "", { volume: 1, chapter: 1 }],
  ["TNG Vol. 22 Chapter 4 Part 2", "", { volume: 22, chapter: 4, part: 2 }],
  ["Nanana’s Buried Treasure Volume 11 Chapter 7.6", "", { volume: 11, chapter: 7, part: 6 }],
  ["1. Good Morning Brother", "https://www.royalroad.com/fiction/21220/mother-of-learning/chapter/301778/1-good-morning-brother", { chapter: 1 }],
  ["第12章 归来", "", { chapter: 12 }],
  ["Prologue: The Fall", "", { chapter: 0 }],
  ["Chapter 1: Regressors First Day", "https://chikari.moe/novels/a-regressors-tale-of-cultivation/2", { chapter: 1 }],
  ["", "https://novelbin.com/b/shadow-slave/chapter-1-nightmare-begins", { chapter: 1 }],
  ["", "https://readnovelfull.com/second-world/chapter-1-1-beta-test.html", { chapter: 1 }],
  ["", "https://shintranslations.com/chapter/tng-vol-22-chapter-4-part-2/", { volume: 22, chapter: 4, part: 2 }],
  ["", "https://www.royalroad.com/fiction/21220/mother-of-learning/chapter/301778/", null],
  ["", "https://archiveofourown.org/works/10057010/chapters/22409387", null],
  ["", "https://chikari.moe/series/omniscient-reader/8", null],
  ["Preview", "https://www.wattpad.com/235603347-empire-of-ashes-preview", null],
  ["DoF 1.6 - A New Home", "https://www.patreon.com/tedsteel/posts/dof-1-6-new-home-167109588", null]
];

test("chapter positions are read from real labels and URLs, and ids are never taken for chapters", () => {
  for (const [label, url, expected] of CASES) {
    assert.deepEqual(parseChapterOrdinal(label, url), expected, `${label || "(no label)"} | ${url}`);
  }
});

test("a materialized novel carries its position, and the re-link checksum is the same as before ordinals", () => {
  const state = applyMutation(createSyncState({ deviceId: "d", now: 0 }), {
    mutationId: "m",
    deviceId: "d",
    novelId: "n",
    generation: 1,
    clock: { wallMs: 1000, logical: 0, actorId: "d" },
    type: "novel.create",
    payload: {
      title: "Novel",
      sourceSite: "example.test",
      createdAt: "2026-01-01T00:00:00.000Z",
      event: { id: "e", url: "https://example.test/novel/chapter-3", label: "Chapter 3" }
    }
  });
  assert.deepEqual(materializeNovel(state.novels.n).lastReadOrdinal, { chapter: 3 });
  // Recorded from 1.1.1; a change makes every remembered account re-upload after upgrading.
  assert.equal(libraryChecksum(state), "556add2760ab85cf");
});
