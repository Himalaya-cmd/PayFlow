-- One-time psql upgrade on a dedicated V018 installation with writers stopped.
\set ON_ERROR_STOP on
BEGIN;
CREATE ROLE payflow_outbox NOLOGIN;
CREATE ROLE payflow_notify NOLOGIN;
CREATE ROLE payflow_merchant NOLOGIN;
CREATE ROLE payflow_reconcile NOLOGIN;
GRANT USAGE ON SCHEMA public TO payflow_outbox,payflow_notify,payflow_merchant,payflow_reconcile;
\ir worker-logins.sql
ALTER ROLE wallet_worker NOLOGIN PASSWORD NULL;
REVOKE payflow_worker FROM wallet_worker;
REVOKE CONNECT ON DATABASE payflow FROM wallet_worker;
-- Remove the legacy group's object and column grants without dropping objects.
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM payflow_worker;
REVOKE EXECUTE ON FUNCTION reconcile_now() FROM payflow_worker;
COMMIT;
