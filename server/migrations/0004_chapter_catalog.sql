CREATE TABLE chapter_catalog (
  site text NOT NULL,
  work_id text NOT NULL,
  expires_at timestamptz NOT NULL,
  due_at timestamptz NOT NULL DEFAULT now(),
  verified_at timestamptz,
  snapshot jsonb,
  etag text,
  modified text,
  outcome text,
  failures integer NOT NULL DEFAULT 0,
  PRIMARY KEY (site, work_id)
);
CREATE INDEX chapter_catalog_due ON chapter_catalog (due_at);
CREATE TABLE chapter_site_limits (
  site text PRIMARY KEY,
  retry_at timestamptz NOT NULL,
  failures integer NOT NULL DEFAULT 0
);
