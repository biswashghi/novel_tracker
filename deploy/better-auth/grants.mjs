import { client } from "../../server/handoff-policy.mjs";
import { digest } from "../../server/sync-rollout.mjs";

export class Refused extends Error {}
export class InvalidGrant extends Refused {}
export function check(ok) {
  if (!ok) throw new Refused("Enrollment refused");
}

export async function transaction(pool, work) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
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
      UPDATE ba.extension_handoff SET refresh_hash=NULL WHERE session_id=$1`,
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

// Serialize rotation and logout per handle. Better Auth uses its own pool
// connection, so never lock its session or token rows around an OAuth call.
export function useGrant(pool, token, operation) {
  return transaction(pool, async (db) => {
    const old = digest(token);
    const { rows } = await db.query(
      `SELECT h.session_id,h.provider,s."userId" AS subject, a."accountId" AS upstream FROM ba.extension_handoff h
      JOIN ba.session s ON s.id=h.session_id
      JOIN ba.account a ON a."userId"=s."userId" AND a."providerId"=h.provider
      WHERE h.refresh_hash=$1 AND s."expiresAt">now() FOR UPDATE OF h`,
      [old],
    );
    if (rows.length !== 1) throw new InvalidGrant();
    const [row] = rows;
    const id = row.session_id;
    if (!operation) {
      await closeSession(db, id);
      return { ok: true };
    }
    const tokens = await operation(row);
    const updated = await db.query(
      "UPDATE ba.extension_handoff SET refresh_hash=$1 WHERE refresh_hash=$2 AND session_id=$3",
      [digest(tokens.refresh_token), old, id],
    );
    check(updated.rowCount === 1);
    return tokens;
  });
}

export function retire(pool, hash) {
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
      `SELECT id FROM ba."user" WHERE encode(sha256(convert_to(id,'UTF8')),'hex')=$1`,
      [hash],
    );
    for (const { id } of result.rows) {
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
