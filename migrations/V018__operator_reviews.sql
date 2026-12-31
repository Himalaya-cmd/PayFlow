CREATE TABLE operators (
 user_id uuid PRIMARY KEY REFERENCES users,
 can_replay boolean NOT NULL DEFAULT false
);
CREATE TABLE reconciliation_runs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 checked_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 issues bigint NOT NULL CHECK(issues>=0),
 details jsonb NOT NULL,
 totals jsonb NOT NULL
);
CREATE TABLE operator_audit (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 actor uuid NOT NULL REFERENCES users,
 target uuid NOT NULL,
 action text NOT NULL CHECK(action IN ('merchant_retry','notification_retry')),
 occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER immutable_review BEFORE UPDATE OR DELETE ON operator_audit FOR EACH ROW EXECUTE FUNCTION immutable_operation();
CREATE TRIGGER immutable_run BEFORE UPDATE OR DELETE ON reconciliation_runs FOR EACH ROW EXECUTE FUNCTION immutable_operation();
CREATE VIEW review_payments AS
 SELECT p.transaction_id,p.state,p.failure_code,p.amount,p.created_at,p.resolved_at,
 f.rule,f.prior_payments,f.prior_failures,f.prior_paise,f.evaluated_at,
 o.event_id,o.attempts,o.published_at,n.created_at AS notified_at
 FROM payment_requests p LEFT JOIN fraud_decisions f USING(source_wallet_id,idempotency_key)
 LEFT JOIN payment_outbox o ON p.transaction_id=o.aggregate_id
 LEFT JOIN notifications n ON n.event_id=o.event_id;
CREATE VIEW review_health AS SELECT
 (SELECT count(*) FROM payment_outbox WHERE published_at IS NULL) AS backlog,
 (SELECT count(*) FROM payment_outbox o LEFT JOIN notifications n USING(event_id) WHERE published_at IS NOT NULL AND n.event_id IS NULL) AS missing,
 (SELECT max(created_at) FROM notifications) AS last_notification,
 (SELECT count(*) FROM merchant_deliveries WHERE delivered_at IS NULL AND dead_at IS NULL) AS merchant_pending;
CREATE VIEW review_dead AS
 SELECT id AS target,'merchant_retry'::text AS action,'delivery_failed' AS reason,dead_at AS failed_at,attempts
 FROM merchant_deliveries WHERE dead_at IS NOT NULL
 UNION ALL
 SELECT d.event_id,'notification_retry',d.reason,d.created_at,NULL FROM notification_dead_letters d
 LEFT JOIN notifications n ON n.event_id=d.event_id WHERE n.event_id IS NULL;

-- No arbitrary payloads, destinations or payments. Recreate a receipt from
-- the canonical outbox only for an exhausted notification with matching IDs.
CREATE FUNCTION replay_dead(actor_id uuid,item uuid,operation text) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM operators WHERE user_id=actor_id AND can_replay) THEN
   RAISE EXCEPTION 'Replay forbidden' USING ERRCODE='42501';
 END IF;
 IF operation='merchant_retry' THEN
  UPDATE merchant_deliveries SET attempts=0,dead_at=NULL,due_at=clock_timestamp(),lease=NULL
   WHERE id=item AND dead_at IS NOT NULL AND delivered_at IS NULL;
 ELSIF operation='notification_retry' THEN
  INSERT INTO notifications(event_id,user_id)
   SELECT o.event_id,w.user_id FROM payment_outbox o JOIN payment_requests p ON p.transaction_id=o.aggregate_id
   JOIN wallets w ON w.id=p.destination_wallet_id
   WHERE o.event_id=item AND o.amount_paise=p.amount AND EXISTS(
     SELECT FROM notification_dead_letters d WHERE d.event_id=item AND d.aggregate_id=o.aggregate_id AND reason='retries_exhausted')
   ON CONFLICT DO NOTHING;
 ELSE RETURN false;
 END IF;
 IF NOT FOUND THEN RETURN false; END IF;
 INSERT INTO operator_audit(actor,target,action) VALUES(actor_id,item,operation);
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION replay_dead(uuid,uuid,text) FROM PUBLIC;

CREATE FUNCTION reconcile_now() RETURNS bigint LANGUAGE sql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
 WITH discrepancies AS MATERIALIZED (SELECT * FROM reconciliation_issues),
 totals AS (SELECT currency,sum(balance)::text AS balances,sum(amount)::text AS openings
   FROM wallets LEFT JOIN wallet_openings ON wallet_id=id GROUP BY currency)
 INSERT INTO reconciliation_runs(issues,details,totals)
 SELECT (SELECT count(*) FROM discrepancies),
 coalesce((SELECT jsonb_agg(sample) FROM (SELECT * FROM discrepancies ORDER BY issue,record_id LIMIT 100) sample),'[]'),
 coalesce((SELECT jsonb_agg(totals) FROM totals),'[]') RETURNING issues
$$;
REVOKE ALL ON FUNCTION reconcile_now() FROM PUBLIC;
