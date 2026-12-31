-- Independent of the short-lived account_deletions replay guard.
CREATE TABLE sync_retirements (
  subject_digest bytea PRIMARY KEY,
  retry_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sync_retirements_due ON sync_retirements(retry_at);
