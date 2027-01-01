-- Run once as the cluster administrator on a dedicated PayFlow installation.
-- These group roles have no passwords. Assign separate login identities externally.
CREATE ROLE payflow_migrator NOLOGIN;
CREATE ROLE payflow_api NOLOGIN;
CREATE ROLE payflow_outbox NOLOGIN;
CREATE ROLE payflow_notify NOLOGIN;
CREATE ROLE payflow_merchant NOLOGIN;
CREATE ROLE payflow_reconcile NOLOGIN;
CREATE ROLE payflow_review NOLOGIN;
GRANT payflow_review TO payflow_api WITH INHERIT FALSE;
GRANT USAGE ON SCHEMA public TO payflow_review;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO payflow_migrator;
GRANT USAGE ON SCHEMA public TO payflow_api, payflow_outbox, payflow_notify, payflow_merchant, payflow_reconcile;
