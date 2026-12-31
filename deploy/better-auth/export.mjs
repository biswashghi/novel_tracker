// Run inside the deployed API container. Output is for the private import pipe only.
import pg from "pg";
import { importPlan, providerKey, emailKey } from "../../server/sync-rollout.mjs";
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, statement_timeout: 6000 });
try {
  const output = process.argv.at(-1);
  if (!["--bindings", "--pipe", "--counts", "--reserved"].includes(output) || (process.stdout.isTTY && output !== "--counts"))
    throw Error();
  await db.connect();
  await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  if (output === "--reserved") {
    // Include disabled, conflicting and unlinked users, even those excluded
    // from the import. Never assign their identity to a new cloud library.
    const { rows } = await db.query(`SELECT u.email, f.identity_provider provider, f.federated_user_id upstream
      FROM realm r JOIN user_entity u ON u.realm_id=r.id
      LEFT JOIN federated_identity f ON f.user_id=u.id AND f.realm_id=r.id WHERE r.name='novel-tracker'`);
    const hashes = new Set();
    for (const { email, provider, upstream } of rows) {
      if (email) hashes.add(emailKey(email));
      if (provider && upstream) hashes.add(providerKey(provider, upstream));
    }
    await db.query("ROLLBACK");
    process.stdout.write(JSON.stringify([...hashes].sort()));
  } else {
    const { rows } = await db.query(`
     WITH identities AS (
       SELECT u.id AS subject, lower(btrim(u.email)) AS email, u.enabled, u.email_verified, u.created_timestamp AS created,
         f.identity_provider AS provider, f.federated_user_id AS upstream,
         count(f.user_id) OVER (PARTITION BY u.id) AS bindings,
         count(*) OVER (PARTITION BY f.identity_provider, f.federated_user_id) AS owners,
         count(*) OVER (PARTITION BY lower(btrim(u.email))) AS emails
       FROM realm r JOIN user_entity u ON u.realm_id=r.id
       LEFT JOIN federated_identity f ON f.user_id=u.id AND f.realm_id=u.realm_id
       WHERE r.name='novel-tracker' AND u.service_account_client_link IS NULL
     )
     SELECT DISTINCT ON(subject) subject, email, provider, upstream, created,
       CASE WHEN NOT (enabled AND email_verified AND coalesce(email,'') LIKE '%@%' AND created>0
             AND bindings>0 AND coalesce(btrim(upstream),'')<>'')
         OR EXISTS(SELECT FROM account_deletions d WHERE d.subject_digest=sha256(convert_to(i.subject,'UTF8')) AND d.expires_at>now())
         THEN 'excluded'
         WHEN bindings>1 OR owners>1 OR emails>1 THEN 'conflicting'
         WHEN provider IN ('google','apple') THEN 'eligible' ELSE 'excluded' END status
     FROM identities i ORDER BY subject,provider`);
    await db.query("ROLLBACK");
    const counts = { eligible: 0, conflicting: 0, excluded: 0 };
    const eligible = [];
    for (const { status, ...entry } of rows) {
      counts[status]++;
      if (status === "eligible") eligible.push(entry);
    }
    const results = output === "--counts" ? counts : output === "--bindings" ? importPlan(eligible) : eligible;
    process.stdout.write(JSON.stringify(results));
  }
} catch {
  console.error("Identity export refused");
  process.exitCode = 1;
} finally {
  await db.end();
}
