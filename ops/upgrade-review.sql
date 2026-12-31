-- Once for a pre-M9 dedicated installation, as the cluster administrator.
BEGIN;
CREATE ROLE payflow_review NOLOGIN;
GRANT payflow_review TO payflow_api WITH INHERIT FALSE;
GRANT USAGE ON SCHEMA public TO payflow_review;
COMMIT;
