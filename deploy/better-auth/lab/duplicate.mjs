import assert from "node:assert/strict";
import { identityExport } from "../../../server/identity-export.mjs";
import { importPlan } from "../../../server/sync-rollout.mjs";
import { importIdentities } from "../import.mjs";

// Rehearse against a seeded library. Only the disposable legacy database
// receives a duplicate, and the entire fixture rolls back before browser sync.
export async function checkDuplicate(admin, db, owner) {
  const tx = await admin.connect();
  const empty = "unverified-registration";
  const inventory = async () => (await tx.query(identityExport)).rows.filter(r => r.email === owner.email);
  const state = async () => (await tx.query(`SELECT state,sequence,
    (SELECT count(*) FROM sync_mutation_receipts WHERE subject=$1) AS receipts
    FROM sync_states WHERE subject=$1`, [owner.subject])).rows;
  try {
    await tx.query("BEGIN");
    const before = await state();
    assert.ok(before.length === 1 && Number(before[0].receipts) > 0);
    await tx.query(`INSERT INTO user_entity
      (id,realm_id,username,email,email_constraint,enabled,email_verified,created_timestamp,not_before)
      SELECT $1,realm_id,$1,upper(email),$1,true,false,created_timestamp-1,0
      FROM user_entity WHERE id=$2`, [empty,owner.subject]);
    const pair = await inventory();
    assert.equal(pair.length,2);
    assert.equal(pair.find(r => r.subject === empty).status,"excluded");
    const eligible = pair.filter(r => r.status === "eligible");
    assert.deepEqual(eligible.map(r => r.subject),[owner.subject]);
    assert.equal(eligible[0].upstream,owner.upstream);
    assert.equal((await importIdentities(db,eligible)).existing,1);
    assert.equal((await importIdentities(db,eligible,importPlan(eligible))).existing,1);

    for (const sql of [
      "UPDATE user_entity SET email_verified=true WHERE id=$1",
      "UPDATE user_entity SET enabled=false WHERE id=$1",
      "INSERT INTO sync_states(subject,state) VALUES ($1,'{}')",
      "INSERT INTO sync_mutation_receipts(subject,mutation_id) VALUES ($1,'prior-write')",
      "INSERT INTO sync_retirements(subject_digest) VALUES (sha256(convert_to($1,'UTF8')))",
      `INSERT INTO federated_identity (identity_provider,user_id,realm_id,federated_user_id,federated_username)
       SELECT 'apple',id,realm_id,'second-owner',username FROM user_entity WHERE id=$1`
    ]) {
      await tx.query("SAVEPOINT evidence");
      await tx.query(sql,[empty]);
      const blocked = await inventory();
      assert.equal(blocked.find(r => r.subject === owner.subject).status,"conflicting");
      assert.ok(!blocked.some(r => r.status === "eligible"));
      await tx.query("ROLLBACK TO evidence");
    }
    assert.deepEqual(await state(),before);
    console.log("Empty duplicate excluded, verified owner and receipts preserved, competing evidence blocked");
  } finally {
    try { await tx.query("ROLLBACK"); } finally { tx.release(); }
  }
}
