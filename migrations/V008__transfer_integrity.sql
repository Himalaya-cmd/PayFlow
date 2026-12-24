-- All changes, including preflight validation, run in one migration transaction.
ALTER TABLE wallets ADD CONSTRAINT wallet_balance_range CHECK (balance <= 9007199254740991);
ALTER TABLE transactions
    ADD CONSTRAINT transaction_amount_range CHECK (amount <= 9007199254740991),
    ADD CONSTRAINT distinct_transfer_wallets CHECK (
        type <> 'transfer' OR (source_wallet_id IS NOT NULL AND destination_wallet_id IS NOT NULL
                              AND source_wallet_id <> destination_wallet_id)
    ),
    ADD CONSTRAINT wallet_idempotency_key UNIQUE NULLS NOT DISTINCT (source_wallet_id, idempotency_key),
    DROP CONSTRAINT transactions_idempotency_key_key;

ALTER TABLE ledger_entries
    ADD CONSTRAINT ledger_amount_range CHECK (amount <= 9007199254740991),
    ADD CONSTRAINT ledger_snapshot_range CHECK (balance_after BETWEEN 0 AND 9007199254740991),
    ADD CONSTRAINT one_entry_per_side UNIQUE (transaction_id, entry_type);

CREATE FUNCTION check_transfer_pair(tx_id UUID) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    tx transactions%ROWTYPE;
    entries INTEGER;
    debits INTEGER;
    credits INTEGER;
BEGIN
    SELECT * INTO tx FROM transactions WHERE id = tx_id;
    IF NOT FOUND OR tx.type <> 'transfer' THEN RETURN; END IF;

    SELECT count(*),
           count(*) FILTER (WHERE entry_type = 'debit' AND wallet_id = tx.source_wallet_id
                            AND amount = tx.amount AND balance_after <= 9007199254740991 - amount),
           count(*) FILTER (WHERE entry_type = 'credit' AND wallet_id = tx.destination_wallet_id
                            AND amount = tx.amount AND balance_after >= amount)
      INTO entries, debits, credits
      FROM ledger_entries WHERE transaction_id = tx_id;

    IF (tx.status = 'completed' AND (entries <> 2 OR debits <> 1 OR credits <> 1))
       OR (tx.status <> 'completed' AND entries <> 0) THEN
        RAISE EXCEPTION 'Invalid ledger for transfer %', tx_id USING ERRCODE = '23514';
    END IF;
END;
$$;

-- Abort before installing triggers if a previously recorded transfer violates the rule.
DO $$
BEGIN
    PERFORM check_transfer_pair(id) FROM transactions WHERE type = 'transfer';
END;
$$;

CREATE FUNCTION validate_transfer_ledger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_TABLE_NAME = 'transactions' THEN
        PERFORM check_transfer_pair(NEW.id);
    ELSE
        PERFORM check_transfer_pair(NEW.transaction_id);
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER transfer_pair
AFTER INSERT OR UPDATE ON transactions DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION validate_transfer_ledger();

CREATE CONSTRAINT TRIGGER ledger_pair
AFTER INSERT ON ledger_entries DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION validate_transfer_ledger();

-- Freeze the payment parameters that define an authorized replay.
CREATE FUNCTION protect_completed_transfer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.type <> NEW.type OR (OLD.type = 'transfer' AND OLD.status = 'completed') THEN
        RAISE EXCEPTION 'Cannot change transaction type or completed transfer' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER completed_transfer_immutable BEFORE UPDATE ON transactions
FOR EACH ROW EXECUTE FUNCTION protect_completed_transfer();
