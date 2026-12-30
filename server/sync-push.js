import {
  acceptsHistoryFloor,
  applyMutationInPlace,
  createSyncState,
  fieldCountAfter,
  findCanonicalNovelId,
  isKnownMutationType,
  MAX_FIELDS_PER_NOVEL,
  materializeNovel,
  purgeExpiredTombstonesInPlace
} from "../src/lib/sync-core.js";
import { clampMutationClock, fitsMutationLimit, MAX_SYNC_ID_LENGTH } from "../src/lib/sync-policy.js";
export { MAX_MUTATIONS_PER_BATCH, MAX_MUTATION_JSON_BYTES } from "../src/lib/sync-policy.js";

// Tombstones count: they hold their id until purged.
export const MAX_NOVELS_PER_ACCOUNT = 20_000;

export async function lockedState(client, subject, { create = true, profile } = {}) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [subject]);
  profile?.mark("advisoryLockMs");
  const deleting = await client.query(
    "SELECT 1 FROM account_deletions WHERE subject_digest = sha256(convert_to($1, 'UTF8')) AND expires_at > now()", [subject]);
  // A stale Kindle form cannot recreate a library during or after deletion.
  if (!create && deleting.rowCount) return null;
  if (deleting.rowCount) throw Object.assign(new Error("Account deletion in progress"), { statusCode: 409 });
  // pg normally parses JSONB inside query(). Read text to time the same
  // single JSON decode independently of the row lock and database round trip.
  const row = await client.query("SELECT state::text AS state, sequence FROM sync_states WHERE subject = $1 FOR UPDATE", [subject]);
  profile?.mark("stateReadMs");
  if (row.rowCount) {
    const state = JSON.parse(row.rows[0].state);
    profile?.mark("stateDecodeMs");
    return { state, sequence: Number(row.rows[0].sequence) };
  }
  if (!create) return null;
  const state = createSyncState();
  delete state.appliedMutations;
  await client.query("INSERT INTO sync_states (subject, state) VALUES ($1, $2)", [subject, state]);
  profile?.mark("stateInitMs");
  return { state, sequence: 0 };
}

// Both push and scheduled cleanup hold the state row lock. Record permanent
// exclusions before processing any offline mutations in the same transaction.
export async function purgeLockedTombstones(client, subject, state) {
  const ids = purgeExpiredTombstonesInPlace(state);
  if (!ids.length) return false;
  // A client below this sequence may have missed a now-removed delete.
  await client.query("UPDATE sync_states SET log_floor_sequence = sequence WHERE subject = $1", [subject]);
  await client.query(
    `INSERT INTO purged_novel_ids (subject, canonical_novel_id)
     SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING`,
    [subject, ids]
  );
  await client.query(
    "DELETE FROM sync_mutations WHERE subject = $1 AND mutation->>'novelId' = ANY($2::text[])",
    [subject, ids]
  );
  return true;
}

function structuralProblem(original) {
  if (
    !original?.mutationId || String(original.mutationId).length > MAX_SYNC_ID_LENGTH ||
    !original?.deviceId || String(original.deviceId).length > MAX_SYNC_ID_LENGTH ||
    !original?.novelId || String(original.novelId).length > MAX_SYNC_ID_LENGTH ||
    !isKnownMutationType(original?.type) || !original?.clock ||
    !Number.isInteger(Number(original.generation)) || Number(original.generation) < 1 ||
    typeof original.payload !== "object" || original.payload === null
  ) return "invalid-mutation";
  if (!fitsMutationLimit(original)) return "payload-too-large";
  return "";
}

const mappingKey = (deviceId, novelId) => `${deviceId}\u0000${novelId}`;

/**
 * Applies one batch inside the caller's transaction and returns the response
 * body. Lookups and inserts are one query each for the whole batch, and the
 * library is materialized once and kept current as mutations apply.
 */
export async function pushMutations(client, subject, mutations, profile) {
  const row = await lockedState(client, subject, { profile });
  return pushLockedMutations(client, subject, mutations, row, profile);
}

// The form may validate a locked row before writing it in the same transaction.
export async function pushLockedMutations(client, subject, mutations, { state, sequence }, profile) {
  const legacyReceipts = Object.hasOwn(state, "appliedMutations");
  const cleaned = await purgeLockedTombstones(client, subject, state);
  const acknowledgedMutationIds = [];
  const rejectedMutations = [];
  const novelIdMappings = [];

  // Structurally invalid mutations are reported, never silently skipped: the
  // client drops only what it hears back about. `index` identifies the one
  // mutation an id cannot.
  const valid = [];
  for (const [index, original] of mutations.entries()) {
    const problem = structuralProblem(original);
    if (problem) rejectedMutations.push({ index, mutationId: String(original?.mutationId || ""), reason: problem });
    else valid.push({ index, original });
  }

  const ids = valid.map(({ original }) => String(original.mutationId));
  const devices = valid.map(({ original }) => String(original.deviceId));
  const localIds = valid.map(({ original }) => String(original.novelId));
  for (const { original } of valid) {
    if (original.payload.aliasOf) {
      devices.push(String(original.deviceId));
      localIds.push(String(original.payload.aliasOf));
    }
  }
  profile?.mark("prepareMs");
  const [receipts, mapped] = await Promise.all([
    client.query("SELECT mutation_id FROM sync_mutation_receipts WHERE subject = $1 AND mutation_id = ANY($2::text[])", [subject, ids]),
    client.query(
      `SELECT device_id, local_novel_id, canonical_novel_id FROM novel_id_mappings
       WHERE subject = $1 AND (device_id, local_novel_id) IN (SELECT * FROM unnest($2::text[], $3::text[]))`,
      [subject, devices, localIds]
    )
  ]);
  const seen = new Set(receipts.rows.map((row) => row.mutation_id));
  const mappings = new Map(mapped.rows.map((row) => [mappingKey(row.device_id, row.local_novel_id), row.canonical_novel_id]));
  // A purged id is never back in the state, so only ids that skip the identity match can be one.
  const purged = new Set((await client.query(
    "SELECT canonical_novel_id FROM purged_novel_ids WHERE subject = $1 AND canonical_novel_id = ANY($2::text[])",
    [subject, [...new Set([...mappings.values(), ...localIds])]]
  )).rows.map((row) => row.canonical_novel_id));

  profile?.mark("lookupMs");
  const materialized = new Map();
  function* library() {
    for (const id of Object.keys(state.novels)) {
      if (!materialized.has(id)) materialized.set(id, materializeNovel(state.novels[id], { includeHistory: false }));
      yield materialized.get(id);
    }
  }

  let novelCount = Object.keys(state.novels || {}).length;
  const newMappings = [];
  const newReceipts = [];
  const applied = [];
  let returnCanonical = false;
  for (const { index, original } of valid) {
    const reject = (reason) => rejectedMutations.push({ index, mutationId: String(original.mutationId), reason });
    const key = mappingKey(String(original.deviceId), String(original.novelId));
    const known = mappings.get(key);
    const canonicalId = known ?? findCanonicalNovelId(state, original, library());
    const remember = () => {
      if (known != null) return;
      mappings.set(key, canonicalId);
      newMappings.push([String(original.deviceId), String(original.novelId), canonicalId]);
    };
    novelIdMappings.push({ localNovelId: original.novelId, canonicalNovelId: canonicalId });

    if (seen.has(String(original.mutationId))) {
      remember();
      acknowledgedMutationIds.push(original.mutationId);
      continue;
    }
    const currentNovel = Object.hasOwn(state.novels, canonicalId) ? state.novels[canonicalId] : undefined;
    // Enforced here, not in sync-core: the server's order is the one every replica sees.
    if (fieldCountAfter(currentNovel, original) > MAX_FIELDS_PER_NOVEL) {
      reject("too-many-fields");
      continue;
    }
    if (!acceptsHistoryFloor(currentNovel, original.payload)) {
      reject("invalid-history-floor");
      continue;
    }
    if (!currentNovel && !purged.has(canonicalId) && original.type === "checkpoint.record") {
      reject("missing-novel");
      continue;
    }
    const isNew = !currentNovel && !purged.has(canonicalId) && original.type !== "novel.restore";
    if (isNew && novelCount >= MAX_NOVELS_PER_ACCOUNT) {
      reject("too-many-novels");
      continue;
    }
    remember();
    seen.add(String(original.mutationId));
    newReceipts.push(String(original.mutationId));
    acknowledgedMutationIds.push(original.mutationId);
    if (purged.has(canonicalId)) continue;

    const lifecycle = original.type === "novel.delete" || original.type === "novel.restore";
    if (lifecycle && currentNovel && Number(original.generation) !== Number(currentNovel.generation)) {
      // The old lifecycle has ended. Record a receipt, but never put the
      // obsolete operation into another replica's log. Return the winning row.
      returnCanonical = true;
      continue;
    }
    sequence += 1;
    const target = original.payload.aliasOf && mappings.get(mappingKey(original.deviceId, original.payload.aliasOf));
    const mutation = clampMutationClock({
      ...original,
      novelId: canonicalId,
      // A signed-out device's generation is local. Preserve v1's behavior
      // for reads and field edits that resolve to an active canonical book.
      generation: !lifecycle && currentNovel?.lifecycle === "active" ? currentNovel.generation : original.generation,
      payload: target ? { ...original.payload, aliasOf: target } : original.payload,
      serverSequence: sequence
    });
    applyMutationInPlace(state, mutation);
    if (isNew && state.novels[canonicalId]) novelCount += 1;
    materialized.delete(canonicalId);
    applied.push(mutation);
  }

  profile?.mark("mergeMs");
  if (newMappings.length) {
    await client.query(
      `INSERT INTO novel_id_mappings (subject, device_id, local_novel_id, canonical_novel_id)
       SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[]) ON CONFLICT DO NOTHING`,
      [subject, newMappings.map((row) => row[0]), newMappings.map((row) => row[1]), newMappings.map((row) => row[2])]
    );
  }
  if (newReceipts.length) {
    await client.query(
      "INSERT INTO sync_mutation_receipts (subject, mutation_id) SELECT $1, unnest($2::text[])",
      [subject, newReceipts]
    );
  }
  if (applied.length) {
    await client.query(
      `INSERT INTO sync_mutations (subject, mutation_id, sequence, mutation)
       SELECT $1, * FROM unnest($2::text[], $3::bigint[], $4::jsonb[])`,
      [subject, applied.map((item) => String(item.mutationId)), applied.map((item) => item.serverSequence), applied.map((item) => JSON.stringify(item))]
    );
  }
  profile?.mark("logWriteMs");
  // sync_mutation_receipts is the durable dedup record, so the JSONB state
  // never keeps its own (see docs/sync-api.md).
  if (applied.length || cleaned || legacyReceipts) {
    delete state.appliedMutations;
    const encoded = JSON.stringify(state);
    profile?.mark("stateEncodeMs");
    await client.query(
      "UPDATE sync_states SET state = $2, sequence = $3, updated_at = now() WHERE subject = $1",
      [subject, encoded, sequence]
    );
    profile?.mark("stateWriteMs");
  }
  return {
    acknowledgedMutationIds,
    rejectedMutations: rejectedMutations.sort((left, right) => left.index - right.index),
    novelIdMappings,
    ...(applied.length || returnCanonical ? { state } : {}),
    mutations: [],
    cursor: String(sequence)
  };
}
