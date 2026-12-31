CREATE TABLE merchants (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 owner_id uuid NOT NULL UNIQUE REFERENCES users,
 wallet_id uuid NOT NULL UNIQUE REFERENCES wallets,
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
 signing_key text NOT NULL DEFAULT (gen_random_uuid()::text || gen_random_uuid()::text),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE merchant_orders (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 merchant_id uuid NOT NULL REFERENCES merchants,
 reference text NOT NULL CHECK(length(reference) BETWEEN 1 AND 64),
 amount bigint NOT NULL CHECK(amount BETWEEN 1 AND 1000000),
 duration int NOT NULL CHECK(duration BETWEEN 1 AND 86400),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL,
 UNIQUE(merchant_id,reference)
);
CREATE TABLE checkout_attempts (
 order_id uuid NOT NULL REFERENCES merchant_orders,
 payer uuid NOT NULL REFERENCES users,
 request_key uuid NOT NULL,
 transaction_id uuid UNIQUE REFERENCES transactions,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(payer,request_key)
);
CREATE UNIQUE INDEX single_settlement ON checkout_attempts(order_id) WHERE transaction_id IS NOT NULL;
CREATE TABLE merchant_deliveries (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 order_id uuid NOT NULL REFERENCES merchant_orders,
 transaction_id uuid NOT NULL UNIQUE REFERENCES transactions,
 kind text NOT NULL CHECK(kind IN ('paid','refund','reversal')),
 attempts int NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
 due_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 lease uuid,
 delivered_at timestamptz,
 dead_at timestamptz,
 CHECK(delivered_at IS NULL OR dead_at IS NULL)
);
CREATE INDEX due_deliveries ON merchant_deliveries(due_at) WHERE delivered_at IS NULL AND dead_at IS NULL;
CREATE FUNCTION queue_merchant_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.transaction_id IS NULL THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='checkout_attempts' THEN
  IF NOT EXISTS(SELECT FROM merchant_orders o JOIN merchants m ON o.merchant_id=m.id
   JOIN transactions t ON t.destination_wallet_id=m.wallet_id JOIN wallets w ON w.id=t.source_wallet_id
   WHERE o.id=NEW.order_id AND w.user_id=NEW.payer AND m.owner_id<>NEW.payer
   AND t.id=NEW.transaction_id AND t.amount=o.amount AND t.status='completed' AND t.type='transfer'
   AND o.expires_at>clock_timestamp())
  THEN RAISE EXCEPTION 'Expired or mismatched checkout' USING ERRCODE='23514'; END IF;
  INSERT INTO merchant_deliveries(order_id,transaction_id,kind) VALUES(NEW.order_id,NEW.transaction_id,'paid');
 ELSE
  INSERT INTO merchant_deliveries(order_id,transaction_id,kind)
    SELECT order_id,NEW.transaction_id,NEW.kind FROM checkout_attempts WHERE transaction_id=NEW.original_id;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER notify_sale AFTER INSERT ON checkout_attempts FOR EACH ROW EXECUTE FUNCTION queue_merchant_event();
CREATE TRIGGER notify_return AFTER INSERT ON payment_returns FOR EACH ROW EXECUTE FUNCTION queue_merchant_event();
CREATE TRIGGER fixed_checkout BEFORE UPDATE OR DELETE ON checkout_attempts FOR EACH ROW EXECUTE FUNCTION immutable_operation();
CREATE TRIGGER fixed_order BEFORE UPDATE OR DELETE ON merchant_orders FOR EACH ROW EXECUTE FUNCTION immutable_operation();
CREATE TRIGGER fixed_merchant BEFORE UPDATE OR DELETE ON merchants FOR EACH ROW EXECUTE FUNCTION immutable_operation();
