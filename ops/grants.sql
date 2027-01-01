-- Run as the schema object owner after migrations, in the PayFlow database.
-- Explicit grants for new runtime roles. No schema ownership, DDL or TRUNCATE.
GRANT SELECT, INSERT ON users, auth_sessions, session_refresh, request_limits,
  transactions, ledger_entries, payment_requests TO payflow_api;
GRANT UPDATE(password_hash,token_version) ON users TO payflow_api;
GRANT UPDATE(revoked_at,reason) ON auth_sessions TO payflow_api;
GRANT UPDATE(consumed_at) ON session_refresh TO payflow_api;
GRANT UPDATE(hits,resets_at) ON request_limits TO payflow_api;
GRANT SELECT, INSERT(user_id,currency), UPDATE(balance,updated_at) ON wallets TO payflow_api;
GRANT UPDATE(status,completed_at) ON transactions TO payflow_api;
GRANT UPDATE(state,transaction_id,failure_code,available) ON payment_requests TO payflow_api;
GRANT INSERT, SELECT(rule) ON fraud_decisions TO payflow_api;
-- Trigger inserts for opening funds and outbox completions.
GRANT INSERT ON wallet_openings, payment_outbox TO payflow_api;
GRANT SELECT(event_id,aggregate_id,amount_paise) ON payment_outbox TO payflow_api;
GRANT SELECT ON notifications TO payflow_api;

GRANT SELECT, UPDATE(lease_id,ready_at,attempts,published_at) ON payment_outbox TO payflow_outbox;
GRANT SELECT(event_id,aggregate_id,amount_paise,occurred_at,event_type,schema_version,published_at)
  ON payment_outbox TO payflow_notify;
GRANT SELECT(transaction_id,destination_wallet_id,amount) ON payment_requests TO payflow_notify;
GRANT SELECT(id,user_id) ON wallets TO payflow_notify;
GRANT INSERT ON notifications, notification_dead_letters TO payflow_notify;
GRANT SELECT(event_id) ON notifications TO payflow_notify;
GRANT SELECT(event_id,aggregate_id,reason) ON notification_dead_letters TO payflow_notify;
GRANT SELECT ON treasury TO payflow_api;
GRANT SELECT, INSERT ON funding_intents, funding_events, payment_returns TO payflow_api;
-- Row locks need one UPDATE privilege. Immutable triggers still reject edits.
GRANT UPDATE(scenario) ON funding_intents TO payflow_api;
-- Remove the original V017 whole-table grants on existing installations too.
REVOKE SELECT, INSERT ON merchants FROM payflow_api;
GRANT SELECT(id,owner_id,wallet_id,name,created_at), INSERT(owner_id,wallet_id,name) ON merchants TO payflow_api;
GRANT SELECT, INSERT ON merchant_orders, checkout_attempts TO payflow_api;
GRANT UPDATE(reference) ON merchant_orders TO payflow_api;
GRANT INSERT ON merchant_deliveries TO payflow_api;
GRANT SELECT, UPDATE(lease,due_at,attempts,delivered_at,dead_at) ON merchant_deliveries TO payflow_merchant;
GRANT SELECT(id,signing_key) ON merchants TO payflow_merchant;
GRANT SELECT(id,merchant_id,reference) ON merchant_orders TO payflow_merchant;
GRANT SELECT(id,amount) ON transactions TO payflow_merchant;
GRANT SELECT ON operators TO payflow_api, payflow_review;
GRANT SELECT ON review_health, review_dead, review_payments, operator_audit, reconciliation_runs TO payflow_review;
GRANT EXECUTE ON FUNCTION replay_dead(uuid,uuid,text) TO payflow_review;
GRANT EXECUTE ON FUNCTION reconcile_now() TO payflow_reconcile;
GRANT SELECT(issues,checked_at) ON reconciliation_runs TO payflow_reconcile;
