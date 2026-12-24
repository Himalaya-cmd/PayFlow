# PayFlow · M1 remediation and M2

## Scope for independent review

- V007 adds account token versions and provisions missing zero-balance wallets. A
  conditional password update revokes previous access and refresh credentials.
  Users with older unversioned tokens must log in again. Wallet GET requests are
  read-only and query by the authenticated owner.
- Compose publishes PostgreSQL on 127.0.0.1, using port 5434 by default.
  The existing development volume and its original credentials were retained.
  For a fresh checkout, copy .env.example to .env and supply independent secrets.
- POST /api/v1/transfers derives the source from the caller, locks both wallets,
  and commits both balances, a matched ledger pair and the payment together.
  Keys are scoped to the source wallet. Matching retries return the original
  sender receipt. A changed payment under the same key returns 409.
- GET /api/v1/transfers and GET /api/v1/transfers/:transactionId are limited to
  participants. Responses omit ledger snapshots and keys. Only the POST receipt
  includes the sender's own before and after balances.
- V008 enforces exact monetary bounds, distinct wallets, scoped keys, matching
  ledger pairs and immutable completed transfers. All applied migrations are
  preserved. The development data check found no financial inconsistencies.

## Remaining work

Independent review comes next. M3's broader payment lifecycle is deferred.
An entirely rolled-back attempt leaves its key available. The simulator uses
test-only opening balances. Deposit and withdrawal APIs remain out of scope.
Offset pagination is deterministic for a fixed data set. Concurrent inserts can
shift subsequent pages. The suite covers bounded concurrency on local PostgreSQL,
with production load and operational recovery left for later work.

## M5 security backlog

Logout clears the refresh cookie. A copied credential can survive logout until
expiry or a password change. Add per-session revocation, refresh rotation with
reuse detection, and device/session management. Review cookie-only browser
transport, CSRF protection, key rotation, TLS, login throttling, registration
and transfer rate limits, and abuse monitoring. Separate application privileges
from test database creation and schema administration. The original disposable
database credential exists in early Git history. Use independent deployment
credentials.

See [verification](TEST_RESULTS.md), [decisions](DECISIONS.md) and
[learning notes](LEARNING_NOTES.md). This status supersedes the historical
milestone summaries in CLAUDE.md and tasks_done.md.
