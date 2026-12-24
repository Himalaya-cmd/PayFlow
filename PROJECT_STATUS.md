# PayFlow project status

## M1 · Authentication and wallet

The local build, lint, migrations and PostgreSQL integration suite passed. See
[TEST_RESULTS.md](TEST_RESULTS.md) for the verification record and
[LEARNING_NOTES.md](LEARNING_NOTES.md) for a guided walkthrough. This supersedes
the historical milestone counts in tasks_done.md and the setup snapshot in CLAUDE.md.

- PostgreSQL 16 runs under Compose. Six migrations cover users, wallets, existing
  transaction and ledger tables, the timestamp trigger fix and unique email lookup.
- Registration stores a bcrypt hash and creates one INR wallet in a single transaction.
  Concurrent duplicates produce one account and a conflict response.
- Login, access and refresh JWTs, profile, password change and cookie logout work
  through Express. Input validation and errors have HTTP regression tests.
- Wallet reads use the authenticated owner. Amounts are integer paise and display
  strings retain two decimal places.

## Boundaries for review

- This is an educational simulator. Logout clears the cookie. A previously copied
  JWT can be reused until expiration, including after a password change. The existing
  API also returns refresh tokens in JSON. Review revocation, cookie-only transport
  for browser clients, login throttling and abuse controls before production use.
- PostgreSQL stores BIGINT. This numeric wallet API rejects balances beyond the
  JavaScript safe integer range. Review a decimal-string API before expanding that range.
- Existing transfer creation and regression tests predate M1. Detail and list endpoints
  still return 501. Duplicate replay can report placeholder balances. Concurrent
  retries and isolation under load need separate review. These are M2 review items.
- V006 fails safely if an older database already has case-only email collisions.
  Resolve ownership explicitly before retrying. This session's database migrated cleanly.
- The local Compose volume retains its original development password. It was present
  in Git history before this work. Use fresh independent credentials in other environments.

## Next step

Independent review of registration rollback, token verification, ownership and
database isolation. M1 is ready for that review. Plan M2 only after approval.
Keep the existing double-entry and append-only rules in CLAUDE.md.
