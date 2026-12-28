#!/bin/sh
set -eu
export API_PASS="$(cat /run/secrets/api)"
export WORKER_PASS="$(cat /run/secrets/worker)"
export MIGRATION_PASS="$(cat /run/secrets/migration)"
psql --no-psqlrc -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
BEGIN;
\i /bootstrap/create-roles.sql
\getenv api API_PASS
\getenv worker WORKER_PASS
\getenv migration MIGRATION_PASS
CREATE ROLE wallet_api LOGIN IN ROLE payflow_api PASSWORD :'api';
CREATE ROLE wallet_worker LOGIN IN ROLE payflow_worker PASSWORD :'worker';
CREATE ROLE wallet_owner LOGIN IN ROLE payflow_migrator PASSWORD :'migration';
GRANT CREATE ON DATABASE payflow TO wallet_owner;
REVOKE ALL ON DATABASE payflow FROM PUBLIC;
GRANT CONNECT ON DATABASE payflow TO wallet_owner,wallet_worker,wallet_api;
COMMIT;
SQL
