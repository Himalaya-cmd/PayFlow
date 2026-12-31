# PayFlow design decisions

## Application boundaries

Keep the modular monolith and direct pg queries. Express controllers translate HTTP,
services choose transaction boundaries, and repositories own parameterized SQL.
An ORM would simplify some CRUD code but would still require understanding the
connection used by a transaction. Shared infrastructure stays in src/shared.

## Pool and migrations

Use the pool for independent statements. Check out a single client for a transaction
and release it in finally. If rollback fails, discard the connection and propagate
the original failure. If PostgreSQL reports ROLLBACK in response to COMMIT, reject
the operation. Savepoint names are constrained identifiers because SQL parameters
can bind values, while savepoint names are part of SQL syntax.

Apply each migration and its tracking row in one transaction. Earlier successful
versions survive a later failure. Operate one migration runner at a time. Keep
applied migrations intact and repair the V003 timestamp trigger with V005.
PostgreSQL already indexes unique fields, so several original indexes duplicate
unique indexes. Retain those until usage can be reviewed independently.

## Accounts

Normalize email on input. V006 adds an index on lower(email) to cover mixed-case
historical records without rewriting their original spelling. PostgreSQL decides
which concurrent registration wins. Translate only an email uniqueness violation
to 409. An application precheck can race with another request.

Keep bcryptjs at cost 12 for compatibility with existing hashes. Hash before acquiring
a database client. Reject inputs over 72 UTF-8 bytes to avoid silent truncation.
Use independent JWT keys, typed claims, expiration checks and a fixed signing
algorithm. Validate configuration before accepting requests. M5 restricts refresh to an HttpOnly cookie. V007 adds a version check against PostgreSQL for each
authenticated request. This costs a database read. It gives password changes an
immediate effect on subsequent access and refresh checks. A conditional update
matches the previously verified hash and increments the version in one statement.
This avoids holding a row lock while bcrypt runs. Requests already authenticated
can finish. M5 also checks the individual session.

## Wallet and money

One transaction inserts the user and the zero-balance wallet. A foreign key prevents
orphan wallets and a unique constraint prevents duplicates. Reading a foreign
wallet by ID returns the same 404 as an unknown wallet. Authentication alone
cannot grant ownership of a resource.

Keep BIGINT paise in PostgreSQL. Parse pg text at the repository boundary and
reject unsafe integers. Format with digit slicing. This retains the numeric JSON
contract while avoiding decimal arithmetic. Exposing arbitrary 64-bit integers
as strings would require a client contract change.

## Verification and scope

Use isolated databases because shared fixtures collide across runs and ledger
history is immutable. This costs a few seconds and needs a local role with
database creation rights. Verify behavior against PostgreSQL rather than relying
only on trigger names.

## M2 · Transfer and ledger decisions

- **Source and locking.** The authenticated user ID selects the source row inside
  the transaction. A single SELECT obtains both wallet rows in PostgreSQL UUID order
  with FOR UPDATE. Input UUIDs are canonicalized first. The database checks paired
  balances within one transaction, with currency and funds checked in the service.
- **M2 history.** V008 scoped successful transactions to a wallet and key.
  M3 extends that scope to admitted requests and permanent rejections.
- **Integrity.** V008 adds per-side uniqueness and deferred constraint triggers on
  transaction and ledger writes. A completed transfer must have the correct debit
  and credit at commit. Other transfer statuses must have zero entries. The
  existing immutable-row trigger protects ledger history. A completed transfer
  cannot change its terms. An upgrade checks existing pairs and aborts on an
  inconsistency. Database pair checks supplement the service's atomic balance
  updates. Reconciliation is still necessary to detect out-of-band writes.
- **Bounds.** Every amount lies in 1 through 9,007,199,254,740,991 paise. Balances
  may also be zero. SQL uses BIGINT and JavaScript uses BigInt for overflow and
  receipt arithmetic. Convert to JSON numbers only within the safe range.
- **Privacy and pagination.** History joins the authenticated wallet to either side
  of the transaction and only selects shared fields. Foreign and missing details
  both yield 404. Limit and offset are bounded, with creation time and UUID as
  descending sort keys. Offset keeps the API simple. Keyset pagination would
  reduce page drift for frequently changing histories.

## M3 · Durable payment decisions

### Request identity and admission

The authenticated user selects one source wallet. A trimmed, case-sensitive
key identifies an intent within that wallet. The matched fields are destination
UUID, integer amount and trimmed, case-sensitive description. Omitted and empty
descriptions match. Zod normalizes the body before admission and rejects malformed
text. Typed columns avoid ambiguities from JSON property order and concatenation.

PostgreSQL first commits an insert with ON CONFLICT DO NOTHING. The next statement
sees the winning terms after a concurrent insert commits. The unique key protects
the reservation even if Node exits before execution. Conflicting terms return 409
and retain the original intent. An existing M2 completed transaction backfills its
own completed request. An unpaired legacy key stays reserved for investigation.

### Payment transitions

| Starting state | Legal decision | Commit condition |
| --- | --- | --- |
| Absent | pending | Validated terms and an owned source |
| pending | completed | Matching transaction, both balance changes and matching immutable journal rows in the same commit |
| pending | failed | Business rejection recorded before financial writes |
| completed or failed | Replay only | Read the stored outcome |

PostgreSQL protects the original terms and terminal states. A unique transaction
reference and deferred checks require both directions of the completion link.
The accounting transaction's pending status is internal to the financial write.
A payment request can outlive the attempt that admitted it. Making execution
a permanent separate processing state would require a way to transfer ownership
after crashes. The transaction's locks already release on rollback or disconnect.

The short admission statement finishes before the financial transaction locks
wallets in UUID order. A fresh READ COMMITTED statement locks and reads the request
after both wallets. Every financial operation uses the checked-out client. Returning
a business rejection from the callback lets the wrapper commit that decision before
the service raises the HTTP error. A SQL exception rolls back the financial work.
A commit error retires the connection. The caller recovers with the original key.

### POST /api/v1/transfers retry contract

| Outcome | Caller action |
| --- | --- |
| 201 completed | Save the transaction ID. An exact repeat reconstructs the original sender receipt from the debit entry |
| 400 validation or 401 authentication | Correct the input or authenticate before admission |
| 404 missing source | No source wallet exists to scope a key. Investigate provisioning |
| 404 missing destination | Same key repeats the rejection. Use a new key for a new payment |
| 422 self, currency, insufficient funds or overflow | Decision is final. A new attempt after funding or changing terms needs a fresh key |
| 409 conflict | Recover the original request details. Changed terms require a deliberately new payment |
| 503 PAYMENT_RETRY_REQUIRED | Back off and retry the identical request and key |
| 500, disconnect or lost response | Outcome may be unknown. Retain the key and terms. Investigate persistent faults and retry with that same key |

A rejection for insufficient funds retains the sender's original available amount.
History omits keys and balance snapshots. Handles are retained without a TTL, so
a delayed retry cannot accidentally become a new authorization. Malformed requests
leave the key free. An admitted request retains its terms through a posting rollback.

### Read-only reconciliation

V010 captures the integer opening amount on INSERT. Production-style registration
opens at zero. Test wallets may be funded once at creation. For an older zero
wallet with no ledger activity the baseline is zero. Other legacy baselines stay
unknown. An inferred opening calculated from today's balance could hide drift.

V011 checks wallet totals, ledger side, count, amount and participant IDs, and the
completed request-to-transaction mapping in a single statement snapshot. Run the
view with a restricted operator role. Separate checks for pending requests can
identify interruptions. Preserve history and investigate flags manually. The view
audits ending amounts and pairs. Historical snapshot ordering and external settlement
remain outside this check.

### Deployment and review

Pause writers while applying V009 through V011. Inspect unpaired historical
transaction keys before permitting manual intervention. The replay code keeps
these keys reserved. A legacy completed transaction is matched on its original
terms and references its original debit entry.

A dedicated payment endpoint or worker would introduce another processing path.
The existing authenticated POST already carries every field required for recovery.
The current bounded protocol uses a second trip to the database for durable
admission. It keeps wallet lock order consistent and avoids a lease or timeout
for abandoned work. Pending requests persist until a matching client returns.
Funds stay available for other payments until an execution acquires both locks.

## M4 · Delivering payment completions

### Boundary and event identity

A direct Kafka send inside the transfer would hold financial locks during network
I/O. A send immediately after commit could be lost on a process exit. V012 adds
an AFTER UPDATE trigger on the existing protected transition to completed. The
insert shares the payment transaction, including deferred commit checks. Failure
to enqueue aborts that transaction. The worker sees only committed rows.

Each new completed request references one unique transaction. The outbox has a
unique foreign key to that reference and its own event UUID. Delivery metadata
can change under lease, while the envelope fields stay immutable. Published rows
are retained for controlled replay. Backfilling old events would notify users of
historical transfers. The migration deliberately leaves them alone. Business
rejections remain synchronous sender decisions. A receiver has no payment to
acknowledge in that case.

The strict version 1 envelope carries eventId, eventType, schemaVersion,
aggregateId (transaction UUID), occurredAt (UTC milliseconds) and payload.amountPaise.
The monetary bound stays within safe integers. The consumer verifies these fields
against PostgreSQL and derives the owner through the destination wallet. This
couples notification processing to the same database and prevents message fields
from redirecting receipts. No passwords, contact information, descriptions,
payment keys, tokens or balance snapshots travel in this envelope.

### Local transport and lifecycle

Use the [Apache Kafka image](https://kafka.apache.org/quickstart/) pinned to
4.3.0 with combined KRaft controller and broker, explicit topic creation,
three partitions and replication factor one. Local Node workers connect on
127.0.0.1. The internal listener serves Compose. The development broker has no
TLS or ACLs. Never expose it to an untrusted network. A named Kafka volume
survives restarts separately from PostgreSQL.

Use [@platformatic/kafka](https://github.com/platformatic/kafka) 2.24.0 for
its TypeScript interfaces, explicit producer acknowledgements and
[manual consumer commits](https://github.com/platformatic/kafka/blob/main/docs/consumer.md).
A librdkafka binding would add a native client distribution to support on Windows.
The chosen package raises the supported Node floor. Use Node 24.6+ or 22.22+
on the 22.x line. Kafka configuration loads only in the event processes.
Running separate commands keeps the shared schema, repository and domain modules
in one deployable codebase. SIGINT and SIGTERM stop polling and allow current
work to finish before closing clients and the pool. An abrupt exit relies on
leases and offset recovery.

### Delivery and ordering

One SQL statement claims eight eligible rows by default with SKIP LOCKED.
Each new lease changes its UUID and lasts 60 seconds on the database clock.
Broker writes run concurrently outside that statement. The producer requests
all in-sync replicas and checks for an assigned offset. At replication factor
one this is only one copy. The final update compares the lease token so an
old publisher cannot complete a replacement claim. Delivery is **at least once**.
Loss or uncertainty of either acknowledgement can produce duplicates.

The client has two retries per operation. Unconfirmed publication stays in
PostgreSQL with delay 1, 2, 4 seconds and so on capped at 300 seconds.
Retain the intent through prolonged outages. Worker operation failures back
off to 30 seconds. Surface overdue events via events:status and logs.
A transaction UUID key groups retries on the same partition with a stable
partition count and partitioner. Kafka orders appends within a partition.
Concurrent publishers, expired leases and retries can reorder distinct payments.
No wallet-wide, global or financial commit order is inferred.

### Inbox, failures and recovery

The notification primary key is the event ID. One INSERT SELECT with conflict
handling verifies a real event, selects the recipient and stores both the receipt
and deduplication marker. A separate inbox table would duplicate this identity.
The consumer can run before the publisher records its acknowledgement. Requiring
published_at at this point would reject valid messages.

Process messages sequentially with automatic offset commits disabled. Resume
from committed offsets, falling back to earliest retained data. Malformed,
unsupported and mismatched records go directly to PostgreSQL quarantine.
Transient notification failures get three tries with 100 and 200 ms waits.
After exhaustion, keep a dead letter. If neither table can be written, close
the stream and rejoin after backoff. Never advance past an unhandled record.

V013 uses topic, partition and offset for quarantine identity because invalid
records may lack event IDs. Keep valid UUIDs, a fixed reason, time, original
location and content digest. Untrusted raw values remain subject to Kafka
retention. Avoid copying arbitrary secrets into logs or PostgreSQL. Keep topic
names unique across recreations. Replay uses the retained outbox by UUID and
preserves the dead-letter audit row. See the [runbook](LEARNING_NOTES.md#18-recovery-and-replay).
Single-node disk loss or consumer downtime beyond retention requires operator
review of published events without receipts. There is no cross-system atomic
commit or guarantee of exactly-once Kafka delivery.

## M5

### Sessions and browser policy

The access JWT is short lived (maximum 15 minutes). It requires an active,
unexpired session, a matching user and the current password version. This adds
a lookup on protected requests. It allows immediate revocation for subsequent
requests. The old cookie access fallback and JSON refresh contract are removed.
Sign in again after upgrading.

Each login has an independent session with a fixed expiry (default 7 days,
maximum 30). An opaque random 32-byte refresh credential travels only via
HttpOnly cookie. JWT_REFRESH_SECRET now keys HMAC-SHA256 digests. High-entropy
machine credentials allow indexed lookup by digest. Human passwords still
use cost-12 bcrypt. A unique partial index permits one current digest per
session. Keep consumed digests through expiry for replay detection.

Login takes a share lock and rechecks the password version after bcrypt.
Registration creates user, wallet and session together. Refresh locks the
session, consumes the old digest and inserts a successor in one transaction.
A second use revokes that family. The transaction returns normally to commit
revocation before the service reports 401. Even a legitimate client race can
trigger this response. A grace period would create a replay opportunity.
This follows the [rotation pattern in RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.html#section-4.14.2).
Logout can revoke via an older cookie in the same family. The password update
trigger invalidates all sessions in the same commit.

Use the [OWASP custom header approach](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html#employing-custom-request-headers-for-ajaxapi)
with one validated origin, explicit preflight headers and methods, credentialed
CORS and SameSite Strict. Cookie refresh and logout always require both Origin
and X-PayFlow-CSRF. Other browser writes require the same pair. Non-browser
JSON clients without Origin or Fetch Metadata can use bearer operations and
sign in. CORS alone cannot authorize access. A compromised allowed origin
could act as the user. Protect the future frontend against script injection.

### Request admission and payment policy

PostgreSQL upserts serialize request counters across processes. Each scope and
key gets a 60-second window beginning with its first request. Defaults are
15 registrations, 20 logins and 60 refreshes per socket IP and 120 payment
submissions per authenticated user. Environment names are REGISTER_LIMIT,
LOGIN_LIMIT, REFRESH_LIMIT and PAYMENT_LIMIT. Inputs are positive integers.
The application ignores X-Forwarded-For. No blind proxy trust. Deploy an edge
limiter and configure a verified proxy topology before using shared proxies.
Invalid JSON and denied origins fail before these counters. A request with
valid JSON can consume capacity even when business validation fails. A 429
provides Retry-After and leaves the payment decision alone.

One source wallet lock serializes payment policy checks with posting. The
READ COMMITTED query runs after the lock and reads terminal payment requests
within the rolling window. It includes pre-upgrade decisions in that window.
The table below lists the first applicable rule in priority order.

| Setting | Default | Decline when |
| --- | ---: | --- |
| FRAUD_LARGE_PAISE | 1000000 | Requested amount exceeds the threshold |
| FRAUD_MAX_FAILURES | 8 | At least this many prior failures, including policy blocks |
| FRAUD_MAX_PAYMENTS | 20 | At least this many prior completions |
| FRAUD_VELOCITY_PAISE | 3000000 | Completed paise plus this request exceeds the threshold |

FRAUD_WINDOW_SECONDS defaults to 60. PostgreSQL uses exact integer amounts and
an exact numeric sum. The audit captures the scoped request, policy snapshot,
time, prior totals and rule. An allow decision still requires normal business
checks. A block becomes a terminal failed request with code risk, exposed only
as PAYMENT_BLOCKED. No completion or ledger pair results. Repeating a key
replays the stored decision before evaluating policy. Failed commits roll
back the audit. Frequent new rejections can extend the failure window.
These thresholds illustrate rules and have no empirical calibration.

### Database and deployment boundaries

Use a dedicated PostgreSQL database and separate process identities. The
following scripts are explicit administrative steps, outside automatic
migrations. The development Compose superuser is only for the local lab.

1. As the administrator, run `psql -X -v ON_ERROR_STOP=1 -f ops/create-roles.sql`
   once in a fresh dedicated installation. It creates three NOLOGIN groups
   and removes PUBLIC schema creation rights. Use separate login principals
   without superuser, database creation, role creation or owner powers.
2. Give only the migration login membership of payflow_migrator. Run
   `npm run db:migrate` under a consistent schema owner, for example a
   migration login configured to SET ROLE payflow_migrator at connection
   startup. On an existing database retain the current object owner for
   upgrades until an administrator reviews ownership. Membership alone
   does not transfer existing object ownership.
3. After migrations run `psql -X -v ON_ERROR_STOP=1 -f ops/grants.sql`
   as object owner. Grant the API login only payflow_api membership and
   the worker login only payflow_worker. Supply distinct DB_USER and
   DB_PASSWORD outside Git per process. Never use migration or test
   credentials for the API or workers. Review new grants with each migration.
4. The API needs financial DML, including balance changes, and the insert
   rights used by triggers. Its role cannot disable triggers, truncate
   history or create a wallet with an explicit opening. These grants do
   not prove that arbitrary SQL using a compromised API account is safe.
   The worker has delivery permissions and selected routing fields, with
   no financial writes, wallet balances or credential reads. The isolated
   test administrator needs CREATEDB and role administration rights.
5. Require TLS at the browser boundary, HTTPS redirects and an isolated
   backend network. Use verified encrypted connections for remote database
   and broker traffic. Current loopback Compose settings are local only.
   Supply independent high-entropy secrets via a secret manager. Avoid
   sharing the HTTP environment file with workers and migration commands.
   They can start without API keys. During key replacement revoke existing
   sessions and require login again. Restrict logs, backups, dead letters
   and audit access. Never log Authorization, cookies, raw request bodies,
   idempotency keys or balances.

## Browser client

Keep the Vite package and lockfile in frontend/. The server and client
have independent builds. The root Vitest configuration discovers backend
tests under tests/ so its PostgreSQL setup never runs in a DOM suite.
TanStack Query caches reads in memory. React Hook Form and Zod validate the
forms. Mutations run explicitly and are never automatically queued offline.
Express remains responsible for authorization, financial state and policy.

All cookie-changing actions share an exclusive [Web Lock](https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API)
through response processing. Concurrent 401 handlers in a tab check whether
another call already renewed its token. Different tabs serialize cookie
rotation and obtain their own in-memory access tokens. No credentials are
broadcast or persisted by JavaScript. An interruption flag prevents blind
replay of an uncertain rotation. New logins and logout change a random
generation marker. Old tabs forget their user and clear Query caches.
The client fails closed without Web Locks. An aborted logout can only
guarantee local sign-out and reports the need to revoke the earlier session.

Review creates a random key. Confirmation uses a wallet-specific Web Lock
and records the exact key, integer amount, recipient and note before sending.
This scoped localStorage entry survives a reload or sign-in. It is readable
by code with access to this origin, so keep secrets out of notes. Once
resolved, a random revision replaces the terms and stops stale confirmations.
Uncertain outcomes retain the terms. A retry must match each typed field
and requires an explicit click. The client never derives a final decision
from a balance change or synthesizes a pending transaction in history.
Clearing site storage loses this recovery information. Independent devices
cannot coordinate new keys. Investigate activity before any new payment.

The interface uses a locally bundled font, Lucide icons and an original
layered SVG river valley. Navigation becomes a bottom bar on narrow screens.
Amounts use digit parsing and BigInt through the safe integer boundary.
No API route, ledger rule or migration changed for this client.

## M6 · Operate the existing monolith

### Release instead of granting CI infrastructure access

Use disposable databases, unique broker topics, unsaved credentials and read-only
repository permissions. GitHub runs both lockfile installs and exercises the
release candidate before packaging the two tagged images on successful main
pushes. Retain the checksum beside the archive for seven days. A reviewer with
repository access can select the verified commit for private deployment.
An automatic production rollout would require external credentials and
rollback authority. A manual, digest-checked promotion fits this simulator.

### Maintain separate process lifetimes

Reuse the same compiled code for the API, migration command, topic setup,
outbox and consumer. Separate processes allow each to drain and restart
independently. Express checks PostgreSQL readiness. The synchronous transfer
still commits its ledger and event together. A long Kafka outage accumulates
a measurable queue. An exclusive dependency on broker readiness would take
working balance transfers offline at the same time.

The API and workers run as the node user with a read-only root filesystem
and dropped capabilities. The unprivileged edge terminates TLS on loopback
and serves the compiled wallet and API under one origin. Browser writes use
the existing exact origin and custom CSRF header. Production refresh uses a
Secure HttpOnly SameSite=Strict host cookie at /. Both the edge and application
set protective headers. PRODUCTION browser assets default to the page origin.
Only the edge appends the trusted network hop and it replaces any client-sent
forwarding chain. Do not enable that setting on a directly accessible API.

### Separate ownership and observation

The PostgreSQL image bootstraps a dedicated cluster with three distinct
login identities and the existing group policies. Migration runs with the
schema owner, then reapplies ops/grants.sql. Workers receive their own
restricted login and broker address. Only the API needs token secrets.
The cluster administrator is confined to the database and operator tasks.
The two workers share a database permission set. Separating their logins
further would make per-worker credential rotation easier at higher operator cost.
Named volumes preserve data across restarts. Local Compose secrets rely on
host filesystem protection. Keep the cluster ID stable across restarts.

Prometheus text format uses one opt-in Node listener per process. Counters
and cumulative histograms use finite outcome sets. A request handler never
asks Kafka or SQL for metrics. Only a publisher scrape reads durable work,
and a scrape error becomes visible to the operator. Pool observations are
per process. Request latency measures server response time. The dashboard
aggregates bucket rates before quantile estimation. The deployment provides
private charts and reproducible checks. Incident routing and alert thresholds
need operator baselines.

### Rehearse failures on a closed network

An explicit override and database marker limit the k6 harness and service
interruptions to the rehearsal installation. Opening funding is an INSERT
in the marked deployment. New senders allow exact checks without deleting
state, changing financial history or disabling policy. The disposable API
window is 22. This intentionally exercises both durable risk denials and 429.
Each scenario checks the original rules, balance sum, immutable pairing and
outbox. Use PostgreSQL as evidence when an HTTP result is uncertain.
Only the drill's restore probe and its own temporary dump are removed on
success. The SQL migrations, payment algorithm and accounting history remain
authoritative. See [operating boundaries](ops/RUNBOOK.md).


## M7 · Funding and compensation

[Architecture](ARCHITECTURE.md) defines issuance. V016 adds one finite non-login
reserve with 1,000,000,000 paise. The V010 opening makes it independently
reconcilable. This wallet serializes funding. Customer fraud thresholds still
apply to returns and ordinary payments. Treasury debits skip customer velocity
limits. A signed provider success can still fail locally on a depleted reserve.

An immutable intent with no event is pending. One terminal row records either
failure or the linked completed transfer. Event IDs and intent IDs are unique.
Use HMAC over timestamp, dot and original bytes with a domain-separated
simulator key. A retry outside five minutes needs a fresh signature.
Returns lock the original before either wallet. At READ COMMITTED a fresh
aggregate after the lock observes earlier returns. V016 repeats the cap and
direction checks in the trigger. Never bypass this path to correct a receipt.


## M8 · Merchant checkout

A merchant's non-login account holds receipts apart from the owner's wallet.
The authenticated owner can open one shop. Unique references per shop
make order creation replayable. A customer confirms only an order ID and UUID
key. Amount and destination come from PostgreSQL. The order lock, unique
settlement index and SQL expiry check prevent two successful charges. The
expiry check runs again after any wallet contention. Merchant revenue groups
by original sale date in UTC and subtracts successful returns.

Use a fixed simulated HTTP receiver configured by an operator. No user URLs
or redirects. A trigger queues each sale or return before commit. Worker
leases permit crash recovery. Delivery is at least once. The receiver must
deduplicate by event ID. A 2xx confirms delivery only. qrcode.react generates
an SVG in the browser without sending a URL to a QR service.


## M9 · Operators and Redis

PostgreSQL remains the durability boundary. Redis holds two ephemeral data
sets. A Lua script uses Redis TIME and one atomic update per HMAC-derived
subject and scope. One token costs 60,000 units. A millisecond earns the
configured per-minute allowance in units. A rejected attempt leaves partial
credit available. Keys expire after two minutes idle. Authentication retains
its PostgreSQL ceiling as well. Redis failure falls back to PostgreSQL fixed
windows and pauses connection attempts for two seconds. Independent counters
allow a transition burst on payments. Durable fraud decisions still apply.
Only queue aggregates can be cached, for three seconds. Permissions, payment
state, ledger, wallet balances and replay decisions always use PostgreSQL.

V018 separates API grants from a non-inherited review role. SET LOCAL ROLE
expires with the transaction. Only an administrator can assign operator
membership. A read-only operator cannot request replay. The replay function
uses a fixed search path and checks permission again. It can rebuild only
an exhausted receipt from authoritative rows or requeue an existing failed
merchant delivery. Success and audit commit together. Reconciliation stores
a count, up to 100 discrepancy samples and per-currency aggregates from one
statement snapshot. Alerts run in Prometheus, with no external notification.


## M10 · Payment Reliability Lab

Keep service control outside Express. The fixed driver verifies the local Docker
endpoint, marked database and API, and the installation's fixture identities.
A read-only mount exposes a validated report only on the marked operator
dashboard. Docker credentials never enter the application container.
The capacity experiment and its trade-offs are in ops/RELIABILITY.md.
Completed wallet decisions read their immutable debit without waiting
for new wallet locks. The pending path still serializes on both wallets.


## React workspaces and portfolio

Keep the intended operation in browser storage until its outcome is known.
Bind it to the signed-in user and API path. Use Web Locks and a completion
marker across tabs. The server still owns all balances, terms, expiry and
receipts. Generate QR codes locally only when an open link is visible.
Keep a plain payment URL available if the optional QR module fails to load.


## Release engineering audit

Apply column grants explicitly after revoking the previous table grant.
Use the unique provider event index as the final arbiter across intents.
Zero inserted rows abort the outer transaction on a conflict. In the
browser let the authenticated router restore an allowed checkout path
after a new session unmounts the sign-in form. See AUDIT.md.
