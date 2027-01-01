import assert from "node:assert/strict";
import { databaseTest } from "./fixtures/database.js";
import { deleteSyncData } from "../server/delete-sync-data.js";
import { deleteRetainedIdentity } from "../server/identity-admin.js";
import { pushMutations } from "../server/sync-push.js";
import { createLocalMutation, createSyncState } from "../src/lib/sync-core.js";

for (const fails of [false, true]) {
  databaseTest(`identity deletion ${fails ? "failure allows a waiting push to resume" : "success blocks a waiting push"}`, async (pool) => {
    const writer = await pool.connect();
    const subject = "temporary-reader";
    try {
      await pushMutations(writer, subject, []);
      await deleteSyncData(pool, subject);
      // Data-only reset lets the same device repopulate.
      const book = createLocalMutation(createSyncState(), {
        novelId: "saved", generation: 1, type: "novel.create", payload: { title: "Keep" }
      });
      await pushMutations(writer, subject, [book]);
      await writer.query("INSERT INTO kindle_sessions VALUES (sha256($1), $2, now(), now() + interval '1 day')",
        [Buffer.from("test-cookie"), subject]);
      let push;
      const deletion = deleteSyncData(pool, subject, {
        async deleteIdentity() {
          const { rows } = await writer.query("SELECT pg_try_advisory_xact_lock(hashtext($1)) AS available", [subject]);
          assert.equal(rows[0].available, false);
          // The waiting writer can reject as soon as COMMIT releases the
          // lock, before the deletion promise returns to this test.
          push = Promise.allSettled([pushMutations(writer, subject, [])]);
          if (fails) throw new Error("Provider unavailable");
        }
      });
      if (fails) {
        await assert.rejects(deletion, /Provider unavailable/);
        const [result] = await push;
        assert.equal(result.status, "fulfilled");
        assert.equal(result.value.cursor, "1");
        assert.equal((await writer.query("SELECT * FROM account_deletions")).rowCount, 0);
        assert.equal((await writer.query("SELECT * FROM sync_mutation_receipts")).rowCount, 1);
        assert.equal((await writer.query("SELECT state FROM sync_states")).rows[0].state.novels.saved.fields.title.value, "Keep");
      } else {
        await deletion;
        const [result] = await push;
        assert.equal(result.status, "rejected");
        assert.equal(result.reason.statusCode, 409);
        assert.match(result.reason.message, /Account deletion in progress/);
      }
      assert.equal((await writer.query("SELECT * FROM kindle_sessions")).rowCount, fails ? 1 : 0);
      await deleteSyncData(pool, subject, { deleteIdentity: async () => {} });
      assert.equal((await writer.query("SELECT * FROM account_deletions WHERE expires_at = 'infinity'")).rowCount, 1);
      assert.equal((await writer.query("SELECT * FROM sync_states")).rowCount, 0);
    } finally {
      writer.release();
    }
  });
}

databaseTest("deletion removes the retained Keycloak user and its dependent rows", async (pool) => {
  await pool.query(`CREATE TABLE user_entity (id text PRIMARY KEY);
    CREATE TABLE federated_identity (user_id text REFERENCES user_entity);
    CREATE TABLE user_consent (id text PRIMARY KEY, user_id text REFERENCES user_entity);
    CREATE TABLE user_consent_client_scope (user_consent_id text REFERENCES user_consent);
    CREATE TABLE offline_user_session (user_session_id text, user_id text);
    CREATE TABLE offline_client_session (user_session_id text);`);
  for (const id of ["leaving", "staying"]) {
    await pool.query("INSERT INTO user_entity VALUES ($1)", [id]);
    await pool.query("INSERT INTO federated_identity VALUES ($1)", [id]);
    await pool.query("INSERT INTO user_consent VALUES ($1, $1)", [id]);
    await pool.query("INSERT INTO user_consent_client_scope VALUES ($1)", [id]);
    await pool.query("INSERT INTO offline_user_session VALUES ($1, $1)", [id]);
    await pool.query("INSERT INTO offline_client_session VALUES ($1)", [id]);
  }
  await deleteSyncData(pool, "leaving", { deleteIdentity: client => deleteRetainedIdentity(client, "leaving") });
  for (const table of ["user_entity", "federated_identity", "user_consent", "user_consent_client_scope",
    "offline_user_session", "offline_client_session"]) {
    const { rows } = await pool.query(`SELECT * FROM ${table}`);
    assert.equal(rows.length, 1, table);
    assert.equal(Object.values(rows[0])[0], "staying", table);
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
