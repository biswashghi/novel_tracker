// Run inside the deployed API container. Output is for the private import pipe only.
import pg from "pg";
import { bindingFor } from "../../server/sync-rollout.mjs";
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, statement_timeout: 6000 });
try {
  const output = process.argv.at(-1);
  if (!["--bindings", "--pipe", "--counts"].includes(output) || (process.stdout.isTTY && output !== "--counts"))
    throw Error();
  await db.connect();
  await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const { rows } = await db.query(`
   WITH identities AS (
     SELECT u.id AS subject, u.email, u.enabled, u.email_verified, u.created_timestamp AS created,
       f.identity_provider AS provider, f.federated_user_id AS upstream,
       count(*) OVER (PARTITION BY u.id) AS bindings,
       count(*) OVER (PARTITION BY f.identity_provider, f.federated_user_id) AS owners
     FROM realm r JOIN user_entity u ON u.realm_id=r.id
     JOIN federated_identity f ON f.user_id=u.id AND f.realm_id=u.realm_id
     WHERE r.name='novel-tracker' AND u.service_account_client_link IS NULL
   )
   SELECT subject, lower(btrim(email)) AS email, provider, upstream, created
   FROM identities i WHERE enabled AND email_verified AND bindings=1 AND owners=1
     AND provider IN ('google','apple') AND email IS NOT NULL AND btrim(email) <> ''
     AND upstream IS NOT NULL AND btrim(upstream) <> ''
     AND NOT EXISTS(SELECT FROM account_deletions d WHERE d.subject_digest=sha256(convert_to(i.subject,'UTF8')) AND d.expires_at>now())
   ORDER BY provider,subject`);
  await db.query("ROLLBACK");
  const emails = new Map();
  for (const row of rows) emails.set(row.email, (emails.get(row.email) || 0) + 1);
  const eligible = rows.filter((row) => emails.get(row.email) === 1);
  const results =
    output === "--counts"
      ? { eligible: eligible.length, ambiguous: rows.length - eligible.length }
      : output === "--bindings"
        ? { mode: "approved-v1", bindings: eligible.map(bindingFor) }
        : eligible;
  process.stdout.write(JSON.stringify(results));
} catch {
  console.error("Identity export refused");
  process.exitCode = 1;
} finally {
  await db.end();
}
