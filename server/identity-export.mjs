// This read-only inventory never reassigns an ID. A verified, uniquely
// linked owner may share an address with exactly one empty, unverified
// registration. Keep both rows and keep the address reserved at cutover.
export const identityExport = `
  WITH identities AS (
    SELECT u.id AS subject, lower(btrim(u.email)) AS email, u.enabled, u.email_verified,
      u.created_timestamp AS created, u.federation_link, f.identity_provider AS provider,
      f.federated_user_id AS upstream, sha256(convert_to(u.id,'UTF8')) AS subject_digest,
      count(f.user_id) OVER (PARTITION BY u.id) AS bindings,
      count(*) OVER (PARTITION BY f.identity_provider, f.federated_user_id) AS owners,
      count(*) OVER (PARTITION BY lower(btrim(u.email))) AS emails
    FROM realm r JOIN user_entity u ON u.realm_id=r.id
    LEFT JOIN federated_identity f ON f.user_id=u.id AND f.realm_id=u.realm_id
    WHERE r.name='novel-tracker' AND u.service_account_client_link IS NULL
  ), empty_registrations AS (
    SELECT email FROM identities i
    WHERE emails=2 AND enabled AND email_verified IS FALSE AND bindings=0 AND federation_link IS NULL
      AND NOT EXISTS (SELECT FROM credential WHERE user_id=i.subject)
      AND NOT EXISTS (SELECT FROM user_required_action WHERE user_id=i.subject)
      AND NOT EXISTS (SELECT FROM offline_user_session WHERE user_id=i.subject)
      AND NOT EXISTS (SELECT FROM kindle_sessions WHERE subject=i.subject)
      AND NOT EXISTS (SELECT FROM sync_states WHERE subject=i.subject)
      AND NOT EXISTS (SELECT FROM sync_mutations WHERE subject=i.subject)
      AND NOT EXISTS (SELECT FROM sync_mutation_receipts WHERE subject=i.subject)
      AND NOT EXISTS (SELECT FROM novel_id_mappings WHERE subject=i.subject)
      AND NOT EXISTS (SELECT FROM purged_novel_ids WHERE subject=i.subject)
      AND NOT EXISTS (SELECT FROM account_deletions d WHERE d.subject_digest=i.subject_digest)
      AND NOT EXISTS (SELECT FROM sync_retirements t WHERE t.subject_digest=i.subject_digest)
  )
  SELECT DISTINCT ON(subject) subject, email, provider, upstream, created,
    CASE WHEN (enabled AND email_verified AND email LIKE '%@%' AND created>0
               AND bindings>0 AND btrim(upstream)<>'') IS NOT TRUE
           OR EXISTS (SELECT FROM account_deletions d WHERE d.subject_digest=i.subject_digest AND d.expires_at>now())
           OR EXISTS (SELECT FROM sync_retirements t WHERE t.subject_digest=i.subject_digest)
         THEN 'excluded'
         WHEN bindings>1 OR owners>1 OR (emails>1 AND NOT EXISTS (
           SELECT FROM empty_registrations e WHERE e.email=i.email
         )) THEN 'conflicting'
         WHEN provider IN ('google','apple') THEN 'eligible' ELSE 'excluded' END status
  FROM identities i ORDER BY subject,provider`;
