# PayFlow · M7–M10 and the React workspaces

Current schema V018. Start PostgreSQL, Redis and Kafka before integration
tests. For a new installation follow [the quickstart](README.md#try-it-locally).
For an upgrade, take a backup and follow [the runbook](ops/RUNBOOK.md)
including role changes. GitHub Actions passed the audited application d1449e7
in [run 53004108628](https://github.com/Himalaya-cmd/PayFlow/actions/runs/53004108628).
Check the README badge for subsequent revisions.

The marked lab completed all nine scenarios three times. Its latest restore
had 22,756 transfers, 45,512 ledger entries and zero discrepancies.
The [measurements](ops/RELIABILITY.md) describe the worker restart, the
short comparisons and two five-minute runs. See [AUDIT.md](AUDIT.md)
for the release review. No public deployment has been made.

## Historical M6 production readiness checkpoint

The modular monolith now has durable sessions, rotating cookie credentials,
request throttling and auditable transfer policy checks. PostgreSQL remains
authoritative. The React browser client uses the real simulator API. No
external payment integration is present. The user authorized M6 after the browser checkpoint.

## Private release rehearsal

Use [the runbook](ops/RUNBOOK.md) for a dedicated installation, including
startup, dashboard access, isolated failures, backup verification and rollback.
See [M6 measurements](ops/MEASUREMENTS.md) for the actual HTTP distributions,
ledger checks and expected denials. No SQL history change was needed.
V015 remains current. A dedicated PostgreSQL owner applies the existing
migrations and runtime grants. The API, outbox relay and notification process
share the backend image and use different privileges from the owner.

The [verification workflow](.github/workflows/verify.yml) checks npm lockfiles,
audits dependencies, builds both packages, runs real PostgreSQL, Kafka and
Playwright checks and rehearses the Compose stack. A passing main push
packages the tested images with a SHA-256 file. Promotion requires an operator.
M6 verification covers one private host. Track longer workloads, failover,
external alert delivery, protected off-host backups and a release image scan
before any broader rollout.

The [verified main release](https://github.com/Himalaya-cmd/PayFlow/actions/runs/52366504849) passed GitHub Actions at
`159c89d`. Use the full commit SHA for the downloadable image tags.
The local and hosted rehearsals passed.

## Run the wallet

Use Node 24.6+ and the backend setup below. Install both packages from
the repository root. Keep the backend environment in the root .env only.

```sh
npm ci
npm --prefix frontend ci
docker compose up -d --wait postgres kafka
npm run db:migrate
npm run events:setup
```

Use separate terminals for `npm run dev`, `npm run worker:outbox`,
`npm run worker:notifications` and `npm --prefix frontend run dev`.
Open http://localhost:5173 in a modern browser with Web Locks and site
storage. Use localhost for both sites. BROWSER_ORIGIN defaults to
http://localhost:5173. The only client setting is VITE_API_ORIGIN,
default http://localhost:3000 with no path or trailing slash. Client
settings are public. Never copy the server credentials into frontend/.

Registration creates an empty wallet. For a funded sender see
[demo provisioning](LEARNING_NOTES.md#21-local-demo-wallets).
Copy the recipient's wallet ID from Overview. Use separate browser
profiles for two signed-in users because tabs share cookies.

The browser supports login, registration, wallet and balance, payment
review and recovery, activity, transfer details, notifications, password
change, sessions and sign-out. See [frontend decisions](DECISIONS.md#browser-client)
and [verification](TEST_RESULTS.md). There is no recipient directory,
pending-status endpoint or device metadata in the API. Pending recovery
is browser-local. Keep the original browser data until an uncertain
payment is resolved.

## Start here

- [OpenAPI 3.1](openapi.yaml) describes all 16 operations. See
  [the browser contract](LEARNING_NOTES.md#19-browser-session-lifecycle)
  and [local demo](LEARNING_NOTES.md#21-local-demo-wallets).
- Follow the setup below. Stop writers during upgrades. V014 adds sessions,
  consumed refresh digests and request counters. V015 adds immutable policy
  decisions and a terminal risk rejection. M4 credentials require a new login.
  Historical transfers and receipts remain intact.
- Set BROWSER_ORIGIN to the exact browser origin. The development default
  is http://localhost:5173. Use the same hostname for the API on port 3000.
  The browser must include credentials for login, registration, refresh
  and logout. Send X-PayFlow-CSRF with value 1 on writes. Keep the short-lived
  access JWT in memory. The refresh secret is confined to an HttpOnly cookie.
- GET /api/v1/auth/sessions lists live sessions. DELETE /api/v1/auth/sessions/{sessionId}
  revokes an owned session. Logout revokes the cookie session. Password changes
  revoke all sessions. Concurrent refresh attempts can invalidate the entire
  affected session. Coordinate refresh across tabs.
- A PAYMENT_BLOCKED response is a durable 422. Replays retain the decision.
  A 429 is temporary and includes Retry-After. See [rules and privileges](DECISIONS.md#m5).
- Tests use disposable databases and require a local administrator capable of
  creating temporary roles for privilege checks. Deployment roles use the
  separate scripts in ops. No production logins are created by migrations.

## M4 event delivery

M1–M3 remain synchronous. A successful payment now also records one completion
in PostgreSQL. Separate processes in the same codebase publish to Kafka and
create a simulated receipt for the recipient. The transfer endpoint and its
retry contract are unchanged. M4 covers completions after V012. Existing
receipts and business rejections generate no retrospective notifications.

## Backend environment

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
M4 delivery semantics continue unchanged.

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

## Remaining scope

For a deployment outside the private rehearsal, trusted TLS, private network access,
secret distribution and separation of actual deployment identities are operator
responsibilities. The local Compose identity remains an administrative development
account. The original disposable database credential exists in early history.
Use new independent secrets for each deployment. Registration retains a 409
conflict, which can reveal account existence. Fixed windows allow bursts at
boundaries and clients behind one IP share authentication counters. Retention
of expired sessions, old counter subjects and audit history needs an operational
policy. No automated purging is enabled.

See [verification](TEST_RESULTS.md), [decisions](DECISIONS.md) and
[learning notes](LEARNING_NOTES.md). This status supersedes the historical
milestone summaries in CLAUDE.md. See [completed tasks](tasks_done.md)
for a quick index of code locations.


## M7 · Funding and compensation

Apply V016 with writers stopped and reapply ops/grants.sql. Funding and
returns use /api/v1/operations. Use UUID keys. Retry identical terms.
A timeout awaits a signed simulator event. There is no automatic external
settlement. POST returns a receipt with status failed on a business decline
(422 for a return). Never use a new key to resolve an uncertain response.
See [M7 design](ARCHITECTURE.md). Earlier milestone counts are historical.


## M8 · Merchant checkout

V017 adds merchant orders, separate settlement accounts and a dedicated
delivery queue. Open Merchant workspace from Overview. Pay a shared link
in a second signed-in profile. Use the original order for a refund.
See ops/RUNBOOK.md for the optional receiver. No customer-facing webhook
URL configuration or real settlement is provided.


## M9 · Operators and Redis

Start PostgreSQL, Kafka and Redis for the suite. The Redis test uses
127.0.0.1 port 6384. Set REDIS_URL=redis://127.0.0.1:6384 for local API
buckets. A missing URL uses PostgreSQL alone. Run npm run worker:reconcile
with worker privileges after applying V018. See ops/RUNBOOK.md for
database grants, proxy configuration and operator provisioning.


## M10 · Payment Reliability Lab

Use ops/RUNBOOK.md and the fixed disposable project for local drills.
The lab measures actual HTTPS submissions and separate k6 traffic.
Only a validated mounted report is available to operators on the marked
installation. No drill command is available to a browser.


## React workspaces and portfolio

Read README.md for local installation, fictional account setup, the hosted
checkout demonstration and the reliability walkthrough. API.md covers
retries and sample requests. Frontend browser tests use a new database,
Kafka topic, operator role and browser profiles per run.


## Release engineering audit

Audit changes require reapplying ops/grants.sql. No further migration.
See AUDIT.md and the runbook for one-shot checks and residual risks.
The verified application remains a private simulator.
