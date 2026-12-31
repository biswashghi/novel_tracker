-- The provider tuple is immutable. A local registration never inherits an
-- imported subject, even if a provider subsequently reuses an address.
CREATE TABLE ba.local_identities (
  subject text PRIMARY KEY REFERENCES ba."user"(id) ON DELETE CASCADE,
  pin text NOT NULL UNIQUE
);
CREATE TABLE ba.disabled_subjects (subject_hash text PRIMARY KEY);
