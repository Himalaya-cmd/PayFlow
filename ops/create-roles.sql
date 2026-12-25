-- Run once as the cluster administrator on a dedicated PayFlow installation.
-- These group roles have no passwords. Assign separate login identities externally.
CREATE ROLE payflow_migrator NOLOGIN;
CREATE ROLE payflow_api NOLOGIN;
CREATE ROLE payflow_worker NOLOGIN;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO payflow_migrator;
GRANT USAGE ON SCHEMA public TO payflow_api, payflow_worker;
