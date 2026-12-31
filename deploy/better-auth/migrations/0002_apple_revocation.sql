-- Only issued for an approved, verified Apple login. The original owner
-- remains the subject, and account retirement removes the encrypted token.
CREATE TABLE ba.apple_revocation (
  subject text PRIMARY KEY REFERENCES ba."user"(id) ON DELETE CASCADE,
  encrypted_token text NOT NULL
);
