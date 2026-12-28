-- Reject even an already-authorized push while the identity is being
-- removed. Keep only a temporary digest, separately from API usage.
CREATE TABLE IF NOT EXISTS account_deletions (
  subject_digest BYTEA PRIMARY KEY,
  expires_at TIMESTAMPTZ NOT NULL
);
