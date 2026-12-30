import { applyMutationInPlace, createLocalMutation, createSyncState } from "../../src/lib/sync-core.js";

export function fixtureLibrary() {
  const state = createSyncState({ deviceId: "reader", now: Date.UTC(2026, 0, 1) });
  let step = 0;
  function add(id, fields = {}, type = "novel.create") {
    const now = Date.UTC(2026, 0, ++step);
    const payload = type === "novel.create" ? {
      title: id, status: "active", sourceSite: "example.test",
      createdAt: new Date(now).toISOString(),
      event: { id: id + "-start", url: `https://example.test/${id}/1`, label: "Chapter " + step },
      ...fields
    } : fields;
    applyMutationInPlace(state, createLocalMutation(state, {
      novelId: id, mutationId: "m" + step, generation: 1, now, payload, type
    }), { now });
  }
  return { state, add };
}

export function sampleShelf() {
  const { state, add } = fixtureLibrary();
  add("orchard", { title: "Été", rating: 4, tags: ["Garden", "Summer"], notes: "daffodils" });
  add("river", { title: "River", status: "paused", rating: 5 });
  add("mirror", { title: "Orchard", aliasOf: "orchard", sourceSite: "mirror.test", status: "paused" });
  add("sun", { title: "Sun", status: "completed" });
  add("dusk", { title: "Dusk", status: "dropped" });
  add("ocean", { title: "Ocean" });
  add("sky", { title: "Sky" });
  add("gone");
  add("gone", {}, "novel.delete");
  return state;
}
