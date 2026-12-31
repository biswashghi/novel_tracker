-- Existing rows need the same reviewed import pass as new rows. Never infer
-- an approved provider binding from whatever happens to be in ba.account.
CREATE TABLE ba.imported_identities (
  subject text PRIMARY KEY REFERENCES ba."user"(id) ON DELETE CASCADE,
  pin text NOT NULL UNIQUE
);
