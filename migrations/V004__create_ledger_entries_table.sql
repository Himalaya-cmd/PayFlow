-- V004: Create ledger_entries table
-- Double-entry bookkeeping: every transaction creates 2 entries (debit + credit)
-- Immutable: no UPDATE or DELETE allowed

CREATE TABLE ledger_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    transaction_id UUID NOT NULL REFERENCES transactions(id) ON DELETE RESTRICT,
    wallet_id UUID NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
    entry_type VARCHAR(10) NOT NULL CHECK (entry_type IN ('debit', 'credit')),
    amount BIGINT NOT NULL CHECK (amount > 0),
    balance_after BIGINT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Index for transaction's ledger entries (reconstruct transaction)
CREATE INDEX idx_ledger_entries_transaction_id ON ledger_entries(transaction_id);

-- Index for wallet's ledger history (audit trail)
CREATE INDEX idx_ledger_entries_wallet_id ON ledger_entries(wallet_id);

-- Index for time-range queries
CREATE INDEX idx_ledger_entries_created_at ON ledger_entries(created_at);

-- Prevent modification of historical ledger entries
-- This trigger blocks UPDATE and DELETE on ledger_entries
CREATE OR REPLACE FUNCTION prevent_ledger_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'Ledger entries are immutable. Cannot % on ledger_entries', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER ledger_entries_immutable
    BEFORE UPDATE OR DELETE ON ledger_entries
    FOR EACH ROW
    EXECUTE FUNCTION prevent_ledger_mutation();

-- Note: No updated_at column or trigger - ledger entries are write-once