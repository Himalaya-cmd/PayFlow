-- Completed M2 payments remain replayable. Destination IDs must also represent
-- missing recipients, so only the source has a wallet foreign key.
CREATE TABLE payment_requests (
    source_wallet_id UUID NOT NULL REFERENCES wallets(id),
    idempotency_key VARCHAR(255) NOT NULL,
    destination_wallet_id UUID NOT NULL,
    amount BIGINT NOT NULL CHECK (amount BETWEEN 1 AND 9007199254740991),
    description TEXT,
    state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','completed','failed')),
    transaction_id UUID UNIQUE REFERENCES transactions(id),
    failure_code TEXT CHECK (failure_code IN ('missing','self','currency','insufficient','overflow')),
    available BIGINT CHECK (available BETWEEN 0 AND 9007199254740991),
    CHECK (failure_code <> 'insufficient' OR available < amount),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    resolved_at TIMESTAMPTZ,
    PRIMARY KEY (source_wallet_id, idempotency_key),
    CHECK ((state = 'completed') = (transaction_id IS NOT NULL)),
    CHECK ((state = 'failed') = (failure_code IS NOT NULL)),
    CHECK ((state <> 'pending') = (resolved_at IS NOT NULL)),
    CHECK ((failure_code IS NOT DISTINCT FROM 'insufficient') = (available IS NOT NULL))
);

-- V008 permits historical non-final rows. Keep those keys reserved for review.
INSERT INTO payment_requests
    (source_wallet_id, idempotency_key, destination_wallet_id, amount, description,
     state, transaction_id, created_at, resolved_at)
SELECT source_wallet_id, idempotency_key, destination_wallet_id, amount, description,
       'completed', id, created_at, coalesce(completed_at, created_at)
FROM transactions WHERE type='transfer' AND status='completed';

CREATE FUNCTION guard_payment_request() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.state = 'pending' THEN RETURN NEW; END IF;
    ELSIF TG_OP = 'UPDATE' THEN
        IF OLD.state = 'pending' AND NEW.state IN ('failed','completed')
           AND (OLD.source_wallet_id, OLD.idempotency_key, OLD.destination_wallet_id,
                OLD.amount, OLD.description, OLD.created_at)
               IS NOT DISTINCT FROM
               (NEW.source_wallet_id, NEW.idempotency_key, NEW.destination_wallet_id,
                NEW.amount, NEW.description, NEW.created_at) THEN
            NEW.resolved_at := clock_timestamp();
            RETURN NEW;
        END IF;
    END IF;
    RAISE EXCEPTION 'Invalid payment transition or immutable request' USING ERRCODE='23514';
END;
$$;

CREATE TRIGGER payment_transition BEFORE INSERT OR UPDATE OR DELETE ON payment_requests
FOR EACH ROW EXECUTE FUNCTION guard_payment_request();

-- Validate both directions at commit, after the ledger pair and request are written.
CREATE FUNCTION verify_payment_link() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    tx_id UUID;
BEGIN
    IF TG_TABLE_NAME = 'transactions' THEN
        IF NEW.type <> 'transfer' OR NEW.status <> 'completed' THEN RETURN NULL; END IF;
        tx_id := NEW.id;
    ELSE
        IF NEW.state <> 'completed' THEN RETURN NULL; END IF;
        tx_id := NEW.transaction_id;
    END IF;
    IF NOT EXISTS (
        SELECT FROM transactions t JOIN payment_requests p ON p.transaction_id=t.id
        WHERE t.id=tx_id AND t.type='transfer' AND t.status='completed' AND p.state='completed'
          AND t.source_wallet_id=p.source_wallet_id AND t.idempotency_key=p.idempotency_key
          AND t.destination_wallet_id=p.destination_wallet_id AND t.amount=p.amount
          AND t.description IS NOT DISTINCT FROM p.description
    ) THEN
        RAISE EXCEPTION 'Unmatched payment completion' USING ERRCODE='23514';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER payment_link AFTER UPDATE ON payment_requests
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION verify_payment_link();

CREATE CONSTRAINT TRIGGER transaction_link AFTER INSERT OR UPDATE ON transactions
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION verify_payment_link();
