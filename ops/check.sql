-- Empty result is necessary but insufficient. Check the event and currency totals too.
SELECT count(*) AS issues FROM reconciliation_issues;
SELECT currency, sum(balance) AS paise FROM wallets GROUP BY currency;
SELECT count(*) AS payments FROM transactions;
SELECT count(*) AS entries FROM ledger_entries;
SELECT count(*) AS unpublished FROM payment_outbox WHERE published_at IS NULL;
SELECT count(*) AS receipts FROM notifications;
SELECT count(*) AS dead_letters FROM notification_dead_letters;
SELECT state, count(*) FROM payment_requests GROUP BY state;
SELECT rule, count(*) FROM fraud_decisions GROUP BY rule;
