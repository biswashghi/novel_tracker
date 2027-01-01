export async function deleteSyncData(database, subject, { deleteIdentity, retireSync = false, localAccount = false } = {}) {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [subject]);
    if (deleteIdentity || (localAccount && retireSync)) {
      if (retireSync) {
        await client.query(`INSERT INTO sync_retirements(subject_digest)
          VALUES (sha256(convert_to($1,'UTF8'))) ON CONFLICT DO NOTHING`, [subject]);
      }
      await client.query("DELETE FROM kindle_sessions WHERE subject = $1", [subject]);
      // Permanent. Another device can hold a valid older login, and its next
      // upload would otherwise recreate the deleted library.
      await client.query(
        `INSERT INTO account_deletions (subject_digest, expires_at)
         VALUES (sha256(convert_to($1, 'UTF8')), 'infinity')
         ON CONFLICT (subject_digest) DO UPDATE SET expires_at = EXCLUDED.expires_at`, [subject]);
    }
    await client.query("DELETE FROM purged_novel_ids WHERE subject = $1", [subject]);
    await client.query("DELETE FROM sync_mutation_receipts WHERE subject = $1", [subject]);
    await client.query("DELETE FROM novel_id_mappings WHERE subject = $1", [subject]);
    await client.query("DELETE FROM sync_states WHERE subject = $1", [subject]);
    await client.query("DELETE FROM sync_mutations WHERE subject = $1", [subject]);
    // Keep the subject locked through the bounded identity request. If it
    // fails, roll back both the marker and the library so sync can resume.
    if (deleteIdentity) await deleteIdentity(client);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
