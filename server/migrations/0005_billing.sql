-- Novel Tracker Plus. One row per purchase as the processor identifies it
-- (Apple's original transaction, a Lemon Squeezy subscription or order, or a
-- grant). No card data, names or email addresses are stored.
CREATE TABLE entitlements (
  source text NOT NULL CHECK (source IN ('app_store', 'web', 'grant')),
  external_id text NOT NULL,
  subject text NOT NULL,
  product text NOT NULL,
  status text NOT NULL,
  expires_at timestamptz,
  will_renew boolean NOT NULL DEFAULT false,
  customer_id text,
  environment text NOT NULL DEFAULT 'production',
  source_updated_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source, external_id)
);
CREATE INDEX entitlements_subject ON entitlements (subject);

-- Processor notifications already handled, so a redelivery changes nothing.
CREATE TABLE billing_events (
  source text NOT NULL,
  event_id text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source, event_id)
);

-- When an account first synced. Rows that exist when this runs get the
-- migration time, which precedes any Plus launch, so they count as existing
-- accounts for the free year.
ALTER TABLE sync_states ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
