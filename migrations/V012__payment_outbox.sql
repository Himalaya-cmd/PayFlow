-- Only new completions generate events. Never resend historical M2/M3 receipts on upgrade.
CREATE TABLE payment_outbox (
    event_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    aggregate_id UUID NOT NULL UNIQUE REFERENCES payment_requests(transaction_id),
    event_type TEXT NOT NULL DEFAULT 'payment.completed' CHECK (event_type='payment.completed'),
    schema_version INT NOT NULL DEFAULT 1 CHECK (schema_version=1),
    occurred_at TIMESTAMPTZ NOT NULL,
    amount_paise BIGINT NOT NULL CHECK (amount_paise BETWEEN 1 AND 9007199254740991),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    -- While claimed, ready_at is the lease deadline. Otherwise it is the next retry.
    ready_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    lease_id UUID,
    published_at TIMESTAMPTZ,
    CHECK (published_at IS NULL OR lease_id IS NULL)
);
CREATE INDEX payment_outbox_due ON payment_outbox(ready_at,event_id) WHERE published_at IS NULL;

CREATE FUNCTION enqueue_completion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO payment_outbox(aggregate_id, occurred_at, amount_paise)
    VALUES (NEW.transaction_id, NEW.resolved_at, NEW.amount);
    RETURN NEW;
END;
$$;

CREATE TRIGGER enqueue_completion AFTER UPDATE ON payment_requests
FOR EACH ROW WHEN (NEW.state='completed') EXECUTE FUNCTION enqueue_completion();

CREATE FUNCTION guard_payment_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND OLD.published_at IS NULL AND
       (OLD.event_id, OLD.aggregate_id, OLD.event_type, OLD.schema_version,
        OLD.occurred_at, OLD.amount_paise) IS NOT DISTINCT FROM
       (NEW.event_id, NEW.aggregate_id, NEW.event_type, NEW.schema_version,
        NEW.occurred_at, NEW.amount_paise) THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Immutable payment event' USING ERRCODE='23514';
END;
$$;
CREATE TRIGGER immutable_payment_event BEFORE UPDATE OR DELETE ON payment_outbox
FOR EACH ROW EXECUTE FUNCTION guard_payment_event();
