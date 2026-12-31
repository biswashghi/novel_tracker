#!/bin/sh
set -eu
# The application never receives the administrator password.
PG_RUNTIME_PASSWORD="$(cat /run/secrets/runtime)" psql -X -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
\getenv runtime_password PG_RUNTIME_PASSWORD
BEGIN;
REVOKE ALL ON DATABASE better_auth FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
CREATE ROLE ba_runtime NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION LOGIN PASSWORD :'runtime_password';
GRANT CONNECT ON DATABASE better_auth TO ba_runtime;
CREATE SCHEMA ba AUTHORIZATION ba_runtime;
ALTER ROLE ba_runtime SET search_path=ba;
COMMIT;
SQL
