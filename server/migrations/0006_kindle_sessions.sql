CREATE TABLE kindle_sessions (
  token_hash BYTEA PRIMARY KEY,
  subject TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  CHECK (expires_at <= created_at + interval '2160 hours')
);

CREATE INDEX kindle_sessions_expiry ON kindle_sessions (expires_at);
CREATE INDEX kindle_sessions_subject ON kindle_sessions (subject);
