-- Record opening funds independently of subsequent ledger activity.
-- Existing wallets without a known baseline remain explicitly unverified.
CREATE TABLE wallet_openings (
    wallet_id UUID PRIMARY KEY REFERENCES wallets(id) ON DELETE CASCADE,
    amount BIGINT CHECK (amount BETWEEN 0 AND 9007199254740991)
);

INSERT INTO wallet_openings(wallet_id, amount)
SELECT id, CASE WHEN balance=0 AND NOT EXISTS (
    SELECT FROM ledger_entries WHERE wallet_id=wallets.id
) THEN 0 END FROM wallets;

CREATE FUNCTION capture_wallet_opening() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO wallet_openings(wallet_id,amount) VALUES (NEW.id, NEW.balance);
    RETURN NEW;
END;
$$;

CREATE TRIGGER capture_opening AFTER INSERT ON wallets
FOR EACH ROW EXECUTE FUNCTION capture_wallet_opening();

CREATE FUNCTION protect_opening() RETURNS trigger LANGUAGE plpgsql AS $opening$
BEGIN
    IF TG_OP='DELETE' AND NOT EXISTS (SELECT FROM wallets WHERE id=OLD.wallet_id) THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Wallet opening is immutable' USING ERRCODE='23514';
END;
$opening$;

CREATE TRIGGER fixed_opening BEFORE UPDATE OR DELETE ON wallet_openings
FOR EACH ROW EXECUTE FUNCTION protect_opening();
