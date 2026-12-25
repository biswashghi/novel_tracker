import assert from "node:assert/strict";
import { databaseTest } from "./fixtures/database.js";
import { deleteSyncData } from "../server/delete-sync-data.js";
import { pushMutations } from "../server/sync-push.js";
import { createLocalMutation, createSyncState } from "../src/lib/sync-core.js";

databaseTest("an authorized push cannot recreate an account while identity deletion is pending", async (pool) => {
  const writer = await pool.connect();
  try {
    const subject = "temporary-reader";
    await pushMutations(writer, subject, []);
    await deleteSyncData(pool, subject);
    // Data-only reset lets the same device repopulate.
    await pushMutations(writer, subject, []);
    assert.equal((await writer.query("SELECT * FROM sync_states")).rowCount, 1);
    await deleteSyncData(pool, subject, { deletingAccount: true });
    // This connection authenticated before deletion. The external identity
    // provider has not responded yet. Retrying deletion must also be safe.
    await assert.rejects(pushMutations(writer, subject, []), { statusCode: 409 });
    await deleteSyncData(pool, subject, { deletingAccount: true });
    assert.equal((await writer.query("SELECT * FROM account_deletions")).rowCount, 1);
    assert.equal((await writer.query("SELECT * FROM sync_states")).rowCount, 0);
  } finally {
    writer.release();
  }
});

databaseTest("purging an old delete advances the log floor and prevents offline recreation", async (pool) => {
  const client = await pool.connect();
  const subject = "purge-reader";
  const device = createSyncState();
  const mutation = (type, payload = {}) => createLocalMutation(device, {
    novelId: "expired", generation: 1, type, payload
  });
  try {
    await client.query("BEGIN");
    const result = await pushMutations(client, subject, [mutation("novel.create", { title: "Old book" }), mutation("novel.delete")]);
    assert.equal(result.cursor, "2");
    await client.query("UPDATE sync_states SET state = jsonb_set(state, '{novels,expired,deletedAtMs}', '1'::jsonb)");
    const replay = mutation("novel.create", { title: "Offline copy" });
    const response = await pushMutations(client, subject, [replay]);
    assert.deepEqual(response.acknowledgedMutationIds, [replay.mutationId]);
    const { rows: [row] } = await client.query("SELECT state, log_floor_sequence FROM sync_states");
    assert.equal(Number(row.log_floor_sequence), 2);
    assert.deepEqual(row.state.novels, {});
    assert.equal((await client.query("SELECT * FROM sync_mutations")).rowCount, 0);
    assert.equal((await client.query("SELECT * FROM purged_novel_ids")).rowCount, 1);
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
});
