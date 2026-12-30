import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Exercise the real release clients, transactional push and snapshot code.
// HTTP authentication is tested separately against staging.
export async function connect(pool, client, server, { replay = false } = {}) {
  const lib = await import(new URL("src/lib/storage.js", client));
  const { syncLibrary } = await import(new URL("src/lib/sync-service.js", client));
  const { SyncClient } = await import(new URL("src/lib/sync-client.js", client));
  const { materializeNovels } = await import(new URL("src/lib/sync-core.js", client));
  const { pushMutations } = await import(new URL("server/sync-push.js", server));
  const { snapshotPage, parseSnapshotCursor } = await import(new URL("server/snapshot-pull.js", server));
  const { version } = JSON.parse(readFileSync(new URL("package.json", client)));
  // Snapshot and incremental pulls acquired library IDs together in v1.
  const probe = snapshotPage({ deviceId: "probe" }, { sequence: 0, pageSize: 1 });
  const hasLibraryId = probe.libraryId === "probe";
  if (server.href === new URL("../../../", import.meta.url).href) assert.ok(hasLibraryId);
  const subject = "reader";
  const calls = { snapshots: 0, replays: 0 };
  const serverState = async () => (await pool.query("SELECT state FROM sync_states WHERE subject=$1", [subject])).rows[0]?.state;
  async function push(mutations) {
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      const result = await pushMutations(db, subject, mutations);
      await db.query("COMMIT");
      return result;
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    } finally {
      db.release();
    }
  }

  const transport = new SyncClient({
    baseUrl: "https://api.test", getAccessToken: () => "fixture",
    clientIdentity: { version, platform: "chrome" },
    async fetchImpl(url, { body, headers }) {
      assert.equal(headers["x-novel-tracker-api-version"], "1");
      assert.equal(headers["x-novel-tracker-client-version"], version);
      assert.equal(headers["x-novel-tracker-client-platform"], "chrome");
      assert.equal(new URL(url).pathname, body ? "/v1/sync/mutations" : "/v1/sync");
      if (!body) {
        const value = new URL(url).searchParams.get("cursor");
        const cursor = Number(value);
        const page = parseSnapshotCursor(value);
        const { rows: [row] } = await pool.query(
          "SELECT state, sequence, log_floor_sequence FROM sync_states WHERE subject=$1", [subject]);
        if (!row) return Response.json({ mutations: [], cursor: "0", hasMore: false });
        if (page || cursor < Number(row.log_floor_sequence)) {
          calls.snapshots++;
          return Response.json(snapshotPage(row.state, {
            sequence: page?.sequence ?? Number(row.sequence), afterNovelId: page?.afterNovelId, pageSize: 1
          }));
        }
        const { rows } = await pool.query(
          "SELECT sequence, mutation FROM sync_mutations WHERE subject=$1 AND sequence>$2 ORDER BY sequence", [subject, cursor]);
        return Response.json({
          cursor: String(rows.at(-1)?.sequence ?? row.sequence), hasMore: false,
          libraryId: hasLibraryId ? row.state.deviceId : undefined,
          mutations: rows.map(({ mutation }) => mutation)
        });
      }
      const result = await push(JSON.parse(body).mutations);
      if (!replay) return Response.json(result);
      // Lose the first reply and return only the duplicate acknowledgement.
      const retry = await push(JSON.parse(body).mutations);
      assert.deepEqual(retry.acknowledgedMutationIds, result.acknowledgedMutationIds);
      assert.equal(retry.cursor, result.cursor);
      calls.replays++;
      return Response.json(retry);
    }
  });
  return {
    lib, calls, serverState, push, subject,
    sync: () => syncLibrary(transport, subject),
    cloud: async () => materializeNovels(await serverState())
  };
}
