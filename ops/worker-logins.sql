\getenv outbox OUTBOX_PASS
\getenv notify NOTIFY_PASS
\getenv merchant MERCHANT_PASS
\getenv reconcile RECONCILE_PASS
CREATE ROLE wallet_outbox LOGIN IN ROLE payflow_outbox PASSWORD :'outbox';
CREATE ROLE wallet_notify LOGIN IN ROLE payflow_notify PASSWORD :'notify';
CREATE ROLE wallet_merchant LOGIN IN ROLE payflow_merchant PASSWORD :'merchant';
CREATE ROLE wallet_reconcile LOGIN IN ROLE payflow_reconcile PASSWORD :'reconcile';
GRANT CONNECT ON DATABASE payflow TO wallet_outbox,wallet_notify,wallet_merchant,wallet_reconcile;
