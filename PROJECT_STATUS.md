# PayFlow · M4 event delivery

M1–M3 remain synchronous. A successful payment now also records one completion
in PostgreSQL. Separate processes in the same codebase publish to Kafka and
create a simulated receipt for the recipient. The transfer endpoint and its
retry contract are unchanged. M4 covers completions after V012. Existing
receipts and business rejections generate no retrospective notifications.

## Run and review M4

Use Node 24.6+ (tested on 24.18.0) or Node 22.22+ on the 22.x line.
Keep the existing private .env. New installations should use .env.example
with independent secrets. From the repository root, run these in order.

```sh
npm ci
docker compose up -d --wait postgres kafka
npm run db:migrate
npm run db:migrate:status
npm run events:setup
```

Run `npm run dev`, `npm run worker:outbox` and `npm run worker:notifications`
in separate terminals. Use Ctrl+C to stop each worker. The app can serve
transfers while the broker or either worker is offline. The tests require
both services and create their own isolated databases, topics and groups.

| Authenticated GET | Result |
| --- | --- |
| `/api/v1/notifications?limit=20&offset=0` | Newest first, maximum 100, offset 0–100000. Returns notifications, limit and offset |
| `/api/v1/notifications/:eventId` | One received payment. Missing and foreign IDs both return 404 |

Each item has eventId, transactionId, type `payment.received`, integer
amountPaise and createdAt. Only the receiving user can read it. Both
routes require the existing bearer access token. Invalid parameters
return 400 and missing credentials return 401. Delivery is asynchronous.

Use `npm run events:status` to inspect unpublished work, current leases,
due items, oldest backlog, last publication and notification, published
events without a receipt, and cumulative dead letters. Worker logs show
30-second liveness and failures. Check progress separately from liveness.
See [the recovery guide](LEARNING_NOTES.md#18-recovery-and-replay).

Local Kafka is a single plaintext broker on loopback with one replica.
Availability and replay depend on retained data. Outbox and inbox rows are
retained indefinitely. No email, SMS or external payment service is involved.
The next step is independent review of M4. M5 and M6 remain outside scope.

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
can shift when new payments arrive.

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
