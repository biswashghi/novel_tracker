import { randomUUID } from "node:crypto";
import { allImported, approvedBindings, bindingFor, digest, emailKey, providerKey, providerSupported } from "../../server/sync-rollout.mjs";
import { Refused, check, transaction } from "./grants.mjs";

export class EmailInUse extends Refused {
  constructor(provider) {
    super("Email belongs to another account");
    this.provider = provider;
  }
}

// A federated account is addressed by provider and immutable upstream ID.
// Never fall back to email lookup for a match. Email can only block creation.
const identity = `SELECT u.id, u.email, a."providerId" provider, a."accountId" upstream, l.pin local_pin, i.pin imported_pin,
    EXISTS(SELECT FROM ba.apple_revocation WHERE subject=u.id) apple_token
  FROM ba.account a JOIN ba."user" u ON u.id=a."userId"
  LEFT JOIN ba.local_identities l ON l.subject=u.id
  LEFT JOIN ba.imported_identities i ON i.subject=u.id
  WHERE u."emailVerified" AND (SELECT count(*) FROM ba.account WHERE "userId"=u.id)=1
    AND NOT EXISTS(SELECT FROM ba.disabled_subjects WHERE subject_hash=encode(sha256(convert_to(u.id,'UTF8')),'hex'))
    AND NOT EXISTS(SELECT FROM ba.retired_subjects WHERE subject_hash=encode(sha256(convert_to(u.id,'UTF8')),'hex'))`;

export async function insertIdentity(tx, { subject, provider, email, upstream, created }) {
  await tx.query(`INSERT INTO ba."user" (id,name,email,"emailVerified","createdAt","updatedAt")
    VALUES ($1,'Novel Tracker reader',$2,true,$3,now())`, [subject, email, new Date(Number(created))]);
  await tx.query(`INSERT INTO ba.account (id,"userId","providerId","accountId","createdAt","updatedAt")
    VALUES ($1,$2,$3,$4,now(),now())`, [randomUUID(), subject, provider, upstream]);
}

export function identityDirectory(db, config) {
  const approved = approvedBindings(config);
  const reserved = new Set(config.registration?.reserved);
  function validate(rows) {
    if (rows.length !== 1) return null;
    const { id, email, provider, upstream, local_pin, imported_pin, apple_token } = rows[0];
    const { pin } = bindingFor({ subject:id, provider, upstream });
    const local = Boolean(local_pin);
    if (local && (!config.directory || imported_pin)) return null;
    const expected = local ? local_pin : allImported(config) ? imported_pin : approved(id)?.pin;
    if (expected !== pin) return null;
    return { id, email, provider, pin, local, appleToken: apple_token };
  }
  async function bySubject(subject, session) {
    const sessionFilter = session ? ` AND EXISTS(SELECT FROM ba.session s JOIN ba.extension_handoff h ON h.session_id=s.id
      WHERE s.id=$2 AND s."userId"=u.id AND s."expiresAt">now() AND h.provider=a."providerId" AND h.refresh_hash IS NOT NULL)` : "";
    const result = await db.query(identity + " AND u.id=$1" + sessionFilter, session ? [subject, session] : [subject]);
    return validate(result.rows);
  }
  async function resolve(provider, { upstream, email, verified }) {
    check(providerSupported(provider) && typeof upstream === "string" && upstream.trim());
    const result = await db.query(identity + ' AND a."providerId"=$1 AND a."accountId"=$2', [provider, upstream]);
    if (result.rows.length || !config.registration || !config.enrollment) return validate(result.rows);
    check(verified && typeof email === "string" && /^[^@\s]+@[^@\s]+$/.test(email));
    const address = email.trim().toLowerCase();
    const owner = await db.query(`SELECT a."providerId" provider FROM ba."user" u
      JOIN ba.account a ON a."userId"=u.id WHERE lower(u.email)=$1`, [address]);
    if (owner.rows.length && owner.rows[0].provider !== provider) throw new EmailInUse(owner.rows[0].provider);
    const held = [providerKey(provider, upstream), emailKey(address)].filter(key => reserved.has(key));
    if (held.length) {
      const released = await db.query("SELECT 1 FROM ba.released_identities WHERE identity_hash=ANY($1)", [held]);
      check(released.rowCount === held.length);
    }
    return transaction(db, async tx => {
      // Serialize with imports and retirement. A concurrent registration
      // either wins or retries from the lookup, never links to another owner.
      await tx.query('LOCK TABLE ba."user", ba.account IN SHARE ROW EXCLUSIVE MODE');
      const collision = await tx.query(`SELECT 1 FROM ba."user" WHERE lower(email)=$1
        UNION ALL SELECT 1 FROM ba.account WHERE "providerId"=$2 AND "accountId"=$3`, [address, provider, upstream]);
      check(!collision.rowCount);
      const id = "ba-" + randomUUID();
      const { pin } = bindingFor({ subject:id, provider, upstream });
      await insertIdentity(tx, { subject:id, email:address, provider, upstream, created:Date.now() });
      await tx.query('INSERT INTO ba.local_identities(subject,pin) VALUES ($1,$2)', [id,pin]);
      return { id, email:address, provider, pin, local:true };
    });
  }
  async function apple(hash) {
    const { rows } = await db.query(identity + " AND a.\"providerId\"='apple' AND encode(sha256(convert_to(u.id,'UTF8')),'hex')=$1", [hash]);
    const entry = validate(rows);
    check(entry && digest(entry.id) === hash);
    return entry;
  }
  return { bySubject, resolve, apple, reserved };
}
