import { readFileSync } from "node:fs";
import { insertIdentity } from "./directory.mjs";
import pg from "pg";
import { importPlan, approvedBindings, bindingFor, digest } from "../../server/sync-rollout.mjs";
import { pathToFileURL } from "node:url";
function check(ok) {
  if (!ok) throw Error("Import conflict");
}
import { transaction } from "./grants.mjs";

export async function importIdentities(pool, entries, approval) {
  const plan = importPlan(entries);
  const apply = approval !== undefined;
  if (apply) {
    check(approval?.mode === plan.mode && approval.bindings?.length === entries.length);
    approvedBindings(approval);
    const reviewed = new Map(approval.bindings.map(row => [row.subjectHash, row]));
    for (const { subjectHash, provider, pin, profile } of plan.bindings) {
      const row = reviewed.get(subjectHash);
      check(row?.provider === provider && row.pin === pin && row.profile === profile);
    }
  }
  return transaction(pool, async db => {
    if (apply) await db.query('LOCK TABLE ba."user", ba.account IN SHARE ROW EXCLUSIVE MODE');
    else await db.query("SET TRANSACTION READ ONLY");
    let inserted = 0;
    for (const { provider, subject, upstream, email, created } of entries) {
      check(!(await db.query("SELECT 1 FROM ba.retired_subjects WHERE subject_hash=$1", [digest(subject)])).rowCount);
      const { pin } = bindingFor({ subject, provider, upstream });
      const prior = await db.query(`SELECT pin FROM ba.imported_identities WHERE subject=$1
        UNION ALL SELECT NULL FROM ba.local_identities WHERE subject=$1`, [subject]);
      check(!prior.rowCount || (prior.rowCount === 1 && prior.rows[0].pin === pin));
      const people = await db.query(
        'SELECT id,email,"emailVerified" AS verified FROM ba."user" WHERE id=$1 OR lower(email)=$2',
        [subject, email],
      );
      const links = await db.query(
        'SELECT "userId","accountId","providerId" FROM ba.account WHERE "userId"=$1 OR ("providerId"=$2 AND "accountId"=$3)',
        [subject, provider, upstream],
      );
      if (people.rowCount || links.rowCount) {
        check(people.rowCount === 1 && links.rowCount === 1);
        const [user] = people.rows,
          [link] = links.rows;
        check(
          user.id === subject &&
            user.email === email &&
            user.verified &&
            link.userId === subject &&
            link.providerId === provider &&
            link.accountId === upstream,
        );
      } else {
        inserted++;
        if (apply) await insertIdentity(db, { subject, provider, email, upstream, created });
      }
      if (apply && !prior.rowCount) {
        await db.query("INSERT INTO ba.imported_identities(subject,pin) VALUES ($1,$2)", [subject,pin]);
      }
    }
    return { mode: apply ? "apply" : "dry-run", newBindings: inserted, existing: entries.length - inserted };
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const db = new pg.Pool({
    host: "nt-ba-db",
    user: "ba_runtime",
    database: "better_auth",
    password: readFileSync("/run/secrets/runtime", "utf8").trim(),
    statement_timeout: 7000,
    connectionTimeoutMillis: 3000,
  });
  try {
    const entries = JSON.parse(readFileSync(0, "utf8"));
    check(["--apply", "--dry-run"].includes(process.argv[2]));
    const approval = process.argv[2] === "--apply"
      ? JSON.parse(readFileSync("/run/nt-pilot/import-approved.json", "utf8")) : undefined;
    const result = await importIdentities(db, entries, approval);
    console.log(JSON.stringify(result));
  } catch (e) {
    console.error("Import refused", e.code || "conflict");
    process.exitCode = 1;
  } finally {
    await db.end();
  }
}
