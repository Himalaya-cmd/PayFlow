ALTER TABLE payment_requests DROP CONSTRAINT payment_requests_failure_code_check,
  ADD CONSTRAINT payment_requests_failure_code_check CHECK (
    failure_code IN ('missing','self','currency','insufficient','overflow','risk')
  );
CREATE INDEX payment_velocity ON payment_requests(source_wallet_id,resolved_at)
  WHERE resolved_at IS NOT NULL;

CREATE TABLE fraud_decisions (
  source_wallet_id UUID NOT NULL,
  idempotency_key VARCHAR(255) NOT NULL,
  evaluated_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp(),
  rule TEXT NOT NULL CHECK (rule IN ('allow','large','frequency','failures','velocity')),
  prior_payments INTEGER NOT NULL,
  prior_failures INTEGER NOT NULL,
  prior_paise NUMERIC NOT NULL,
  policy JSONB NOT NULL,
  PRIMARY KEY(source_wallet_id,idempotency_key),
  FOREIGN KEY(source_wallet_id,idempotency_key) REFERENCES payment_requests(source_wallet_id,idempotency_key)
);
CREATE FUNCTION protect_fraud_decision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Immutable fraud decision' USING ERRCODE='23514';
END;
$$;
CREATE TRIGGER immutable_fraud BEFORE UPDATE OR DELETE ON fraud_decisions
FOR EACH ROW EXECUTE FUNCTION protect_fraud_decision();
