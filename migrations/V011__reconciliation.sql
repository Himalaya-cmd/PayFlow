-- A single SELECT observes one consistent PostgreSQL snapshot.
CREATE VIEW reconciliation_issues AS
WITH journal AS (
    SELECT wallet_id, sum(CASE WHEN entry_type='credit' THEN amount ELSE -amount END) AS net
    FROM ledger_entries GROUP BY wallet_id
), pairs AS (
    SELECT t.id, t.status, t.source_wallet_id, t.destination_wallet_id, t.idempotency_key,
           t.amount, t.description,
           count(e.id) AS entries,
           count(*) FILTER (WHERE e.wallet_id=t.source_wallet_id AND e.entry_type='debit'
                            AND e.amount=t.amount) AS debits,
           count(*) FILTER (WHERE e.wallet_id=t.destination_wallet_id AND e.entry_type='credit'
                            AND e.amount=t.amount) AS credits
    FROM transactions t LEFT JOIN ledger_entries e ON e.transaction_id=t.id
    WHERE t.type='transfer' GROUP BY t.id
)
SELECT CASE WHEN o.amount IS NULL THEN 'unknown_opening' ELSE 'wallet_mismatch' END AS issue,
       w.id AS record_id, o.amount + coalesce(j.net,0) AS expected_paise, w.balance::numeric AS actual_paise
FROM wallets w LEFT JOIN wallet_openings o ON o.wallet_id=w.id
LEFT JOIN journal j ON j.wallet_id=w.id
WHERE o.amount IS NULL OR w.balance <> o.amount + coalesce(j.net,0)
UNION ALL
SELECT 'ledger_mismatch', id, NULL, NULL FROM pairs
WHERE (status='completed' AND (entries<>2 OR debits<>1 OR credits<>1))
   OR (status<>'completed' AND entries<>0)
UNION ALL
SELECT 'payment_mismatch', coalesce(t.id,p.transaction_id), NULL, NULL
FROM pairs t FULL JOIN (SELECT * FROM payment_requests WHERE state='completed') p
  ON p.transaction_id=t.id
WHERE t.id IS NULL OR p.transaction_id IS NULL OR t.status<>'completed'
   OR (t.source_wallet_id,t.destination_wallet_id,t.amount,t.idempotency_key,t.description)
      IS DISTINCT FROM
      (p.source_wallet_id,p.destination_wallet_id,p.amount,p.idempotency_key,p.description);
