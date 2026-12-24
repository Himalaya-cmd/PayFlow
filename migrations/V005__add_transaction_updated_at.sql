-- The V003 trigger writes NEW.updated_at but the original table lacks that column.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
