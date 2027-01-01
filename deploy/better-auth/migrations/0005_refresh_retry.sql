-- A client that never received its new token can still use the old one.
ALTER TABLE ba.extension_handoff ADD COLUMN previous_hash text;
-- Reserved logins whose account was deleted. They can register a new account.
CREATE TABLE ba.released_identities (identity_hash text PRIMARY KEY);
