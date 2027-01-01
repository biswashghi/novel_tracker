import { client, sessionSeconds } from "../../server/handoff-policy.mjs";
import { digest, emailKey, providerKey } from "../../server/sync-rollout.mjs";

export class Refused extends Error {}
export class InvalidGrant extends Refused {}
export function check(ok) {
  if (!ok) throw new Refused("Enrollment refused");
}

export async function transaction(pool, work, isolation = "SERIALIZABLE") {
  const db = await pool.connect();
  try {
    await db.query("BEGIN ISOLATION LEVEL " + isolation);
    const result = await work(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

export async function closeSession(db, session) {
  if (!session) return;
  await db.query(
    `WITH revoked AS (UPDATE ba."oauthRefreshToken" SET revoked=now()
      WHERE "sessionId"=$1 AND "clientId"=$2 AND revoked IS NULL),
      ended AS (UPDATE ba.session SET "expiresAt"=now() WHERE id=$1)
      UPDATE ba.extension_handoff SET refresh_hash=NULL,previous_hash=NULL WHERE session_id=$1`,
    [session, client],
  );
}

export async function consume(db, { sub, provider, jti, exp }, matches) {
  const { rows } = await db.query(
    `SELECT a."accountId" upstream FROM ba.account a JOIN ba."user" u ON u.id=a."userId"
      WHERE u.id=$1 AND u."emailVerified" AND a."providerId"=$2
        AND (SELECT count(*) FROM ba.account b WHERE b."userId"=u.id)=1`,
    [sub, provider],
  );
  check(rows.length === 1 && matches(rows[0].upstream));
  const consumed = await db.query(
    `INSERT INTO ba.extension_handoff(jti,expires,provider)
      VALUES($1,to_timestamp($2),$3) ON CONFLICT DO NOTHING`,
    [jti, exp, provider],
  );
  check(consumed.rowCount === 1);
}

export async function activate(db, jti, session, tokens) {
  const saved = await db.query(
    `UPDATE ba.extension_handoff SET session_id=$2,refresh_hash=$3
        WHERE jti=$1 AND expires>now() AND session_id IS NULL`,
    [jti, session, digest(tokens.refresh_token)],
  );
  check(saved.rowCount === 1);
}

const storedToken = token => digest(token, "base64url");

// Better Auth replays its reply to a reused token for a short window, then treats
// reuse as theft and revokes every session of the reader. A phone that lost the
// reply often retries later than that, and a restart can interrupt a rotation.
// Put the old token back and retire the one that never arrived. This commits
// before the rotation, so it has to be safe to repeat.
function restoreGrant(db, session, token) {
  return db.query(
    `UPDATE ba."oauthRefreshToken" SET revoked=CASE WHEN token=$3 THEN NULL ELSE now() END,
        "rotatedAt"=NULL,"rotationReplayResponse"=NULL,"rotationReplayExpiresAt"=NULL
      WHERE "sessionId"=$1 AND "clientId"=$2 AND (token=$3 OR revoked IS NULL)
        AND EXISTS(SELECT FROM ba."oauthRefreshToken" o WHERE o."sessionId"=$1 AND o.token=$3 AND o.revoked IS NOT NULL
          AND (o."rotationReplayResponse" IS NULL OR o."rotationReplayExpiresAt"<now()+interval '10 seconds'))`,
    [session, client, storedToken(token)],
  );
}

// Serialize rotation and logout per handle. Better Auth uses its own pool
// connection, so never lock its session or token rows around an OAuth call.
// READ COMMITTED lets a request that waited behind another rotation of the same
// token match the updated row, and get the same reply. The previous token is
// accepted until the client uses the newer one, which proves it arrived.
export function useGrant(pool, token, operation, tokens = pool) {
  return transaction(pool, async (db) => {
    const old = digest(token);
    const { rows } = await db.query(
      `SELECT h.session_id,h.provider,h.refresh_hash,s."userId" AS subject, a."accountId" AS upstream FROM ba.extension_handoff h
      JOIN ba.session s ON s.id=h.session_id
      JOIN ba.account a ON a."userId"=s."userId" AND a."providerId"=h.provider
      WHERE h.refresh_hash IS NOT NULL AND $1 IN (h.refresh_hash,h.previous_hash)
        AND s."expiresAt">now() FOR UPDATE OF h`,
      [old],
    );
    if (rows.length !== 1) throw new InvalidGrant();
    const [row] = rows;
    const id = row.session_id;
    if (!operation) {
      await closeSession(db, id);
      return { ok: true };
    }
    await restoreGrant(tokens, id, token);
    const grant = await operation(row);
    const next = digest(grant.refresh_token);
    if (next === row.refresh_hash) return grant;
    await db.query("UPDATE ba.extension_handoff SET refresh_hash=$1,previous_hash=$2 WHERE session_id=$3", [next, old, id]);
    await db.query('UPDATE ba.session SET "expiresAt"=now()+make_interval(secs => $2) WHERE id=$1', [id, sessionSeconds]);
    // Nothing accepts older tokens again, and each holds an encrypted reply.
    await db.query(`DELETE FROM ba."oauthRefreshToken" WHERE "sessionId"=$1 AND revoked IS NOT NULL AND token<>$2`,
      [id, storedToken(token)]);
    return grant;
  }, "READ COMMITTED");
}

export function retire(pool, hash, reserved = new Set()) {
  return transaction(pool, async (db) => {
    // Serialize with imports, including a stale reviewed plan waiting to apply.
    await db.query(
      'LOCK TABLE ba."user", ba.account IN SHARE ROW EXCLUSIVE MODE',
    );
    await db.query(
      "INSERT INTO ba.retired_subjects(subject_hash) VALUES($1) ON CONFLICT DO NOTHING",
      [hash],
    );
    const result = await db.query(
      `SELECT u.id,u.email,a."providerId" provider,a."accountId" upstream FROM ba."user" u
        LEFT JOIN ba.account a ON a."userId"=u.id WHERE encode(sha256(convert_to(u.id,'UTF8')),'hex')=$1`,
      [hash],
    );
    for (const { id, email, provider, upstream } of result.rows) {
      for (const key of [emailKey(email), providerKey(provider, upstream)].filter(key => reserved.has(key))) {
        await db.query("INSERT INTO ba.released_identities VALUES($1) ON CONFLICT DO NOTHING", [key]);
      }
      await db.query(
        'DELETE FROM ba.extension_handoff WHERE session_id IN (SELECT id FROM ba.session WHERE "userId"=$1)',
        [id],
      );
      await db.query('DELETE FROM ba."oauthRefreshToken" WHERE "userId"=$1', [
        id,
      ]);
      await db.query('DELETE FROM ba.session WHERE "userId"=$1', [id]);
      await db.query('DELETE FROM ba.account WHERE "userId"=$1', [id]);
      await db.query('DELETE FROM ba."user" WHERE id=$1', [id]);
    }
    return { ok: true };
  });
}
