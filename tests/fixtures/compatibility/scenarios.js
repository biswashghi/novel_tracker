import assert from "node:assert/strict";

// Histories shared across released clients. The expected results are separate
// from the actions so changing a write cannot silently change its assertion.
export const scenarios = [
  { name: "cloud Undo", run: linkAfterUndo, undoOn: "cloud", expected: { chapter: 12 } },
  { name: "local Undo", run: linkAfterUndo, undoOn: "local", expected: { chapter: 12 } },
  { name: "offline note and read", run: offlineEdit, expected: { chapter: 2, notes: "offline" } },
  { name: "mixed batch", run: offlineEdit, addBook: true, expected: { chapter: 2, notes: "offline", books: 2 } },
  { name: "two restores", run: restoreBoth, expected: { chapter: 1 } },
  // The server guards the restored generation. The client reconciles field
  // clocks when linking local data. Test each policy on its candidate side.
  { name: "delayed delete", candidate: "server", run: delayedDelete, expected: { chapter: 1 } },
  { name: "older personal fields", candidate: "client", run: linkFields, seed: seedFields,
    expected: { chapter: 1, history: 2, notes: "new", rating: 5 } },
  { name: "mixed field times", candidate: "client", run: linkFields, seed: seedFields, editAgain: true,
    expected: { chapter: 1, history: 2, notes: "later note", rating: 5 } }
];

async function linkAfterUndo({ id, undo, sync, read, second }, { undoOn }) {
  if (undoOn === "cloud") {
    await undo(id);
    await sync();
  }
  second();
  const local = await read(2);
  assert.notEqual(local.id, id, "the second device must exercise canonical ID remapping");
  if (undoOn === "local") await undo(local.id);
  for (let n = 3; n <= 12; n++) await read(n);
}

async function offlineEdit({ lib, id, read, sync, undo, first, second }, { addBook }) {
  second();
  await sync();
  await lib.updateNovel(id, { notes: "offline" });
  await read(2);
  if (addBook) {
    await lib.upsertNovel({ title: "Other", sourceSite: "other.test", lastReadChapterUrl: "https://other.test/b/1" });
  }
  first();
  await undo(id);
  await sync();
}

async function delayedDelete({ lib, id, sync, undo, first, second }) {
  second();
  await sync();
  await lib.deleteNovel(id);
  first();
  await undo(id);
  await sync();
}

async function restoreBoth({ lib, id, sync, first, second }) {
  await lib.deleteNovel(id);
  await sync();
  second();
  await sync();
  await lib.restoreNovel(id);
  first();
  await lib.restoreNovel(id);
  await sync();
}

async function seedFields({ read, second }) {
  second();
  await read(1, { notes: "old", rating: 1 });
}

async function linkFields({ lib, id, sync, second }, { editAgain }) {
  await lib.updateNovel(id, { notes: "new", rating: 5 });
  await sync();
  second();
  if (editAgain) await lib.updateNovel((await lib.getNovels())[0].id, { notes: "later note" });
}
