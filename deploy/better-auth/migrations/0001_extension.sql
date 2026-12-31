CREATE TABLE IF NOT EXISTS ba.extension_handoff(
    jti text PRIMARY KEY, expires timestamptz NOT NULL, session_id text UNIQUE,
    refresh_hash text UNIQUE, provider text NOT NULL CHECK (provider IN ('google','apple'))
  );
CREATE UNIQUE INDEX IF NOT EXISTS ba_binding ON ba.account ("providerId","accountId");
CREATE UNIQUE INDEX IF NOT EXISTS ba_resource_link ON ba."oauthClientResource" ("clientId","resourceId");
CREATE TABLE IF NOT EXISTS ba.retired_subjects(
  subject_hash text PRIMARY KEY, retired_at timestamptz NOT NULL DEFAULT now()
);
