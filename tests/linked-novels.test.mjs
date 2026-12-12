import test from "node:test";
import assert from "node:assert/strict";
import { canLink, groupLinkedNovels } from "../src/lib/linked-novels.js";

const shown = (novels) => groupLinkedNovels(novels).map((novel) => [novel.id, novel.linked.map((linked) => linked.id)]);

test("linked novels show on their root's card, and a broken link shows the novel on its own", () => {
  assert.deepEqual(shown([{ id: "a" }, { id: "b", aliasOf: "a" }, { id: "c", aliasOf: "b" }]), [["a", ["b", "c"]]]);
  assert.deepEqual(shown([{ id: "a", aliasOf: "b" }, { id: "b", aliasOf: "a" }]), [["a", []], ["b", []]], "a loop counts as no link");
  assert.deepEqual(shown([{ id: "a", aliasOf: "deleted" }]), [["a", []]]);
});

test("a link that would loop is refused", () => {
  const novels = [{ id: "a" }, { id: "b", aliasOf: "a" }];
  assert.equal(canLink("a", "b", novels), false);
  assert.equal(canLink("a", "a", novels), false);
  assert.equal(canLink("b", "a", novels), true);
});
