CREATE TABLE auth_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  token_version INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  reason TEXT CHECK (reason IN ('logout','replay','password','manual')),
  CHECK ((revoked_at IS NULL) = (reason IS NULL))
);
CREATE INDEX auth_sessions_owner ON auth_sessions(user_id) WHERE revoked_at IS NULL;

-- Consumed digests remain evidence of reuse until the family expires.
CREATE TABLE session_refresh (
  digest BYTEA PRIMARY KEY CHECK (octet_length(digest)=32),
  session_id UUID NOT NULL REFERENCES auth_sessions(id),
  consumed_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX one_live_refresh ON session_refresh(session_id) WHERE consumed_at IS NULL;

CREATE FUNCTION revoke_after_password_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE auth_sessions SET revoked_at=clock_timestamp(),reason='password'
  WHERE user_id=NEW.id AND revoked_at IS NULL;
  RETURN NEW;
END;
$$;
CREATE TRIGGER revoke_credentials AFTER UPDATE OF token_version ON users
FOR EACH ROW WHEN (OLD.token_version <> NEW.token_version)
EXECUTE FUNCTION revoke_after_password_change();

CREATE TABLE request_limits (
  scope TEXT NOT NULL,
  subject BYTEA NOT NULL,
  resets_at TIMESTAMPTZ NOT NULL,
  hits INTEGER NOT NULL CHECK(hits>0),
  PRIMARY KEY(scope,subject)
);
