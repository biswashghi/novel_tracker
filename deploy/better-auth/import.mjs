import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { bindingFor, approvedBindings } from "../../server/sync-rollout.mjs";
import { pathToFileURL } from "node:url";
function check(ok) {
  if (!ok) throw Error("Import conflict");
}
export async function importIdentities(db, entries, apply = false) {
  check(Array.isArray(entries));
  approvedBindings({ mode: "approved-v1", bindings: entries.map(bindingFor) });
  check(new Set(entries.map((e) => e.email.toLowerCase())).size === entries.length);
  check(new Set(entries.map((e) => JSON.stringify([e.provider, e.upstream]))).size === entries.length);
  await db.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
  let inserted = 0;
  try {
    await db.query('LOCK TABLE ba."user", ba.account IN SHARE ROW EXCLUSIVE MODE');
    for (const { provider, subject, upstream, email, created } of entries) {
      check(typeof subject === "string" && subject.trim() && typeof upstream === "string" && upstream.trim());
      check(email === email.trim().toLowerCase() && email.includes("@") && Number(created) > 0);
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
      await db.query(
        'INSERT INTO ba."user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES ($1,$2,$3,true,$4,now())',
        [subject, "Novel Tracker reader", email, new Date(Number(created))],
      );
      await db.query(
        'INSERT INTO ba.account (id,"providerId","accountId","userId","createdAt","updatedAt") VALUES ($1,$2,$3,$4,now(),now())',
        [randomUUID(), provider, upstream, subject],
      );
      inserted++;
    }
    await db.query(apply ? "COMMIT" : "ROLLBACK");
    return { mode: apply ? "apply" : "dry-run", newBindings: inserted, existing: entries.length - inserted };
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const db = new pg.Client({
    host: "nt-ba-db",
    user: "ba_runtime",
    database: "better_auth",
    password: readFileSync("/run/secrets/runtime", "utf8").trim(),
    statement_timeout: 7000,
    connectionTimeoutMillis: 3000,
  });
  try {
    await db.connect();
    const entries = JSON.parse(readFileSync(0, "utf8"));
    check(["--apply", "--dry-run"].includes(process.argv[2]));
    // An apply operation must match a separately reviewed set, even if the source changed.
    if (process.argv[2] === "--apply") {
      const config = JSON.parse(readFileSync("/run/nt-pilot/import-approved.json", "utf8"));
      check(config.mode === "approved-v1" && config.bindings.length === entries.length);
      const approved = approvedBindings(config);
      for (const entry of entries) check(approved(entry.subject)?.pin === bindingFor(entry).pin);
    }
    const result = await importIdentities(db, entries, process.argv[2] === "--apply");
    console.log(JSON.stringify(result));
  } catch (e) {
    console.error("Import refused", e.code || "conflict");
    process.exitCode = 1;
  } finally {
    await db.end();
  }
}
