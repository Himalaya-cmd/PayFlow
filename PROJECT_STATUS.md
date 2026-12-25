# PayFlow · M3 ready for independent review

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

## M3 · Durable payment decisions

The existing POST /api/v1/transfers contract uses the authenticated source wallet
and the body field idempotencyKey. M3 keeps the original 201 receipt and adds
durable failed decisions. A submitted business rejection now consumes the key.
A later deliberate attempt needs a fresh key. Network uncertainty and server
failures call for the original key and identical terms.

| State | Financial effect | Same request on retry |
| --- | --- | --- |
| pending | Reservation only | Lock and resume synchronously |
| completed | One transfer and one debit/credit pair | Replay the original 201 |
| failed | Permanent rejection with zero financial rows | Replay the original 404 or 422 |

Changed terms return 409 in all three states. Invalid input fails before admission.
The existing participant history contains financial transactions. A pending or
failed request has no receipt ID. See [the retry contract](DECISIONS.md) and
[PostgreSQL checks](TEST_RESULTS.md).

V009 imports completed M2 transfers. V010 records starting funds at wallet creation.
V011 exposes the read-only reconciliation_issues view. An unknown opening requires
historical evidence. Preserve the original financial rows during investigation.

## Review boundaries

The HTTP client drives recovery by resubmitting the same request. Pending requests
can remain idle indefinitely. Keys have no automatic expiry. Review operational
retention and monitoring before production use. Run schema upgrades with payment
writers stopped. The simulator uses isolated, test-funded wallets. Pagination
can shift when new payments arrive. M4 awaits approval.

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
