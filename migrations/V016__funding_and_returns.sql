-- The only new issuance is a V010 opening. This identity cannot authenticate.
CREATE TABLE treasury (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  wallet_id uuid UNIQUE NOT NULL REFERENCES wallets
);
WITH owner AS (
  INSERT INTO users(email,full_name,password_hash)
  VALUES(gen_random_uuid() || '@treasury.invalid','Simulator treasury','!') RETURNING id
), reserve AS (
  INSERT INTO wallets(user_id,balance,currency) SELECT id,1000000000,'INR' FROM owner RETURNING id
)
INSERT INTO treasury(wallet_id) SELECT id FROM reserve;

CREATE FUNCTION immutable_operation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Immutable financial operation' USING ERRCODE='23514';
END $$;
CREATE TRIGGER fixed_treasury BEFORE UPDATE OR DELETE ON treasury
FOR EACH ROW EXECUTE FUNCTION immutable_operation();

CREATE TABLE funding_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_id uuid NOT NULL REFERENCES wallets,
  request_key uuid NOT NULL,
  amount bigint NOT NULL CHECK(amount BETWEEN 1 AND 1000000),
  scenario text NOT NULL CHECK(scenario IN ('success','failure','duplicate','timeout')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(wallet_id,request_key)
);
-- No event = pending. Exactly one immutable terminal event per intent.
CREATE TABLE funding_events (
  event_id uuid PRIMARY KEY,
  intent_id uuid UNIQUE NOT NULL REFERENCES funding_intents,
  outcome text NOT NULL CHECK(outcome IN ('success','failure')),
  transaction_id uuid UNIQUE REFERENCES transactions,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(outcome='success' OR transaction_id IS NULL)
);
CREATE FUNCTION verify_funding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.transaction_id IS NOT NULL AND NOT EXISTS (
    SELECT FROM transactions t JOIN funding_intents i ON i.id=NEW.intent_id
    JOIN treasury r ON r.wallet_id=t.source_wallet_id
    WHERE t.id=NEW.transaction_id AND t.status='completed' AND t.type='transfer'
      AND t.destination_wallet_id=i.wallet_id AND t.amount=i.amount
  ) THEN RAISE EXCEPTION 'Invalid funding link' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER funding_link BEFORE INSERT ON funding_events FOR EACH ROW EXECUTE FUNCTION verify_funding();
CREATE TRIGGER fixed_intent BEFORE UPDATE OR DELETE ON funding_intents FOR EACH ROW EXECUTE FUNCTION immutable_operation();
CREATE TRIGGER fixed_event BEFORE UPDATE OR DELETE ON funding_events FOR EACH ROW EXECUTE FUNCTION immutable_operation();

CREATE TABLE payment_returns (
  original_id uuid NOT NULL REFERENCES transactions,
  request_key uuid NOT NULL,
  kind text NOT NULL CHECK(kind IN ('refund','reversal')),
  amount bigint NOT NULL CHECK(amount BETWEEN 1 AND 9007199254740991),
  transaction_id uuid UNIQUE REFERENCES transactions,
  rejection text CHECK(rejection IN ('limit','declined')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(original_id,request_key),
  CHECK((transaction_id IS NULL) = (rejection IS NOT NULL))
);
CREATE FUNCTION check_return() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE original transactions%ROWTYPE;
DECLARE returned numeric;
BEGIN
  SELECT * INTO STRICT original FROM transactions WHERE id=NEW.original_id FOR NO KEY UPDATE;
  IF original.type<>'transfer' OR original.status<>'completed'
    OR EXISTS (SELECT FROM payment_returns WHERE transaction_id=original.id)
  THEN RAISE EXCEPTION 'Invalid original payment' USING ERRCODE='23514'; END IF;
  IF NEW.transaction_id IS NULL THEN RETURN NEW; END IF;
  SELECT coalesce(sum(amount),0) INTO returned FROM payment_returns
    WHERE original_id=original.id AND transaction_id IS NOT NULL;
  IF returned + NEW.amount > original.amount
    OR (NEW.kind='reversal' AND NEW.amount<>original.amount)
    OR NOT EXISTS (SELECT FROM transactions WHERE id=NEW.transaction_id
        AND status='completed' AND type='transfer' AND amount=NEW.amount
        AND source_wallet_id=original.destination_wallet_id
        AND destination_wallet_id=original.source_wallet_id)
    OR EXISTS (SELECT FROM payment_returns WHERE original_id=NEW.transaction_id)
  THEN RAISE EXCEPTION 'Invalid compensation' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER validate_return BEFORE INSERT ON payment_returns FOR EACH ROW EXECUTE FUNCTION check_return();
CREATE TRIGGER fixed_return BEFORE UPDATE OR DELETE ON payment_returns FOR EACH ROW EXECUTE FUNCTION immutable_operation();
