import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { importPlan, approvedBindings, digest } from "../../server/sync-rollout.mjs";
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
        continue;
      }
      inserted++;
      if (!apply) continue;
      await db.query(
        'INSERT INTO ba."user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES ($1,$2,$3,true,$4,now())',
        [subject, "Novel Tracker reader", email, new Date(Number(created))],
      );
      await db.query(
        'INSERT INTO ba.account (id,"providerId","accountId","userId","createdAt","updatedAt") VALUES ($1,$2,$3,$4,now(),now())',
        [randomUUID(), provider, upstream, subject],
      );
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
