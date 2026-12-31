# Study PayFlow from an HTTP request to a database row

Start with [PROJECT_STATUS.md](PROJECT_STATUS.md) for scope and
[TEST_RESULTS.md](TEST_RESULTS.md) for evidence. Read each section with the named
files open. [DECISIONS.md](DECISIONS.md) records the trade-offs.

## 1. Run a local copy

Use Node.js 24.6+ or 22.22+ on the 22.x line, npm, Docker Compose and a local PostgreSQL role allowed
to create databases. Run commands from the repository root. If you already have a
working local .env, keep it private. For a fresh checkout, copy .env.example to .env using
the names below. Use a new database password and independent access-signing and refresh-digest keys.
Generate each value locally with a password manager. Keep credentials out of shell
history, screenshots and Git.

| Variable | Value or purpose |
| --- | --- |
| DB_PASSWORD | Required by the app and Compose. Use the actual password for an existing volume |
| DB_HOST, DB_PORT | localhost and 5434 for the published Compose port |
| DB_USER, DB_NAME | payflow and payflow for the supplied service |
| JWT_ACCESS_SECRET, JWT_REFRESH_SECRET | Separate random strings, each at least 32 characters |
| JWT_ACCESS_EXPIRY, JWT_REFRESH_EXPIRY | Defaults 15m and 7d. Positive integer plus s, m, h or d |
| NODE_ENV, PORT | development and 3000 by default |
| LOG_LEVEL, LOG_PRETTY | info and false by default |
| KAFKA_PORT | Loopback port for the broker. Default 9092 |
| KAFKA_TOPIC | payflow.payments.v1 |
| KAFKA_GROUP | payflow.notifications.v1 |

```sh
npm ci
docker compose up -d --wait postgres kafka
docker compose ps
npm run db:migrate
npm run db:migrate:status
npm run events:setup
npm run build
npm run lint
npm test
npm run dev
```

Wait for PostgreSQL health before migrating. The image initializes its password
when it creates the data directory. Changing a local variable on a populated
volume leaves the database role's password intact. Preserve the volume.

Visit GET /health to check the HTTP process. The health route reports application
liveness. The database healthCheck function executes a separate SELECT 1.
The integration suite needs local permission to create temporary databases and roles.

## 2. Find your way through the modular monolith

One Node process serves multiple business modules. One PostgreSQL database owns
the durable state. The folders let you follow one operation without reading the
entire program.

```text
src/
  index.ts                    process startup
  app.ts                      middleware, routes, error conversion
  cli/migrate.ts              migration command
  cli/events.ts               topic setup, workers, status and controlled replay
  modules/
    auth/                     account, login, JWT middleware and profile
    wallets/                  owner reads and balance conversion
    transfers/                payment, scoped replay and participant history
    notifications/            delivery, simulated receipts and owner-only reads
  shared/
    config/                   dotenv and Zod startup checks
    database/                 pool, transactions, migration runner
    events/                   event shape, client factories and broker settings
    errors/  logging/         HTTP error classes and Pino
    middleware/               validation and Express async wrapper
    utils/crypto.ts           password and token operations
migrations/                   ordered database changes
tests/                        HTTP, PostgreSQL and Kafka verification
```

A route chooses the order of middleware. A controller reads the validated request
and builds a response. A service decides which business operations belong together.
A repository speaks SQL and maps database rows into values the service can use.

```text
POST /api/v1/auth/register
  -> JSON parser -> validate(registerSchema)
  -> registerController -> register -> hashPassword
  -> withTransaction
       BEGIN
       createUser(client) -> new UUID
       createWallet(client, { userId: newUser.id })
       openSession(client) -> session and refresh digest
       COMMIT
  -> HttpOnly cookie + 201 JSON with access token

Any failed insert -> ROLLBACK -> release client -> Express error handler
```

Find this flow in src/modules/auth/routes/auth.routes.ts, the register controller
and src/modules/auth/services/auth.service.ts. All three repository calls receive the
same client. The response exposes id, email and fullName. The stored hash stays
inside the server.

## 3. Pooling, transactions and failure

Opening a PostgreSQL connection costs time. A pool keeps sessions available for
reuse. In src/shared/database/pool.ts, getPool initializes lazily. A single query
can borrow any available connection. A pool limit bounds the number that one
process can open. When every client is busy, requests wait. Monitor total,
idle and waiting counts. A client leak often appears as a growing wait queue.

PostgreSQL attaches transaction state to a session. Calling the pool separately
for BEGIN and an INSERT risks two different sessions. withTransaction in
src/shared/database/transaction.ts holds one PoolClient for the whole callback.
Hashing happens first so CPU work does not occupy that client.

```text
Client A   BEGIN -> INSERT user -> INSERT wallet -> COMMIT -> release
Client B   BEGIN -> INSERT user -> constraint error -> ROLLBACK -> release
```

If a SQL statement fails, PostgreSQL can leave the transaction aborted.
Catching the JavaScript exception alone cannot restore it. The helper checks the
command PostgreSQL returns on commit. It discards a client if rollback fails so
the next borrower receives a usable connection. A savepoint records a position
inside one transaction. Rolling back to it undoes only later statements. An
outer rollback can still undo everything.

Read tests/integrity.test.ts for the difference between a real SQL constraint
failure and a simulated broken connection. Read tests/auth-wallet.test.ts for the
temporary wallet constraint. The important observation is the missing user row
after the failed request, even though the user insert ran first.

## 4. Migrations and schema guarantees

The runner in src/shared/database/migrate.ts discovers zero-padded SQL files,
checks schema_migrations and applies pending versions in order. The SQL and
its tracking insert share one transaction. Rerunning a completed version skips it.
A failed migration remains pending. A later migration can correct a deployed schema
without editing files that other developers already applied.

| Version | What to inspect |
| --- | --- |
| V001 | UUID identity, email uniqueness, password_hash, full_name and timestamp function |
| V002 | One wallet per user, non-negative BIGINT balance and default INR |
| V003 | Existing transaction constraints, unique idempotency key and update trigger |
| V004 | Ledger references, positive amounts, update and delete rejection |
| V005 | Supplies the column that the V003 update trigger writes |
| V006 | Unique index on lower(email) for normalized lookup and concurrent inserts |
| V007 | Token version and missing legacy wallets |
| V008 | Scoped payment keys, safe bounds and commit-time ledger checks |
| V009 | Durable requests and protected final decisions |
| V010 | Wallet opening amounts recorded at creation |
| V011 | Read-only reconciliation of balances, pairs and payment terms |

```text
users.id 1 ─── 0..1 wallets.user_id
wallets.id ─── ledger_entries.wallet_id
transactions.id ─── ledger_entries.transaction_id
```

A unique foreign key enforces at most one wallet. The registration transaction
provides the other half of the rule by inserting the initial wallet. The database
checks nonnegative balances even if someone bypasses Express. The ledger trigger
prevents row updates and deletes. A trigger on individual rows cannot prove that a
pair of entries balances, so financial operations also need transactional checks.

Try these read-only queries in psql. Use a disposable development database.

```sql
SELECT current_database();
SELECT version, name FROM schema_migrations ORDER BY version;
SELECT count(*) AS accounts_without_wallet
FROM users u LEFT JOIN wallets w ON w.user_id = u.id
WHERE w.id IS NULL;
SELECT balance, currency FROM wallets LIMIT 3;
```

A zero count is expected for accounts created through registration. A primary
key speeds up lookup by ID. A unique constraint automatically creates an index.
The expression index matches the lower(email) lookup. Additional indexes cost
space and work on every write.

## 5. Passwords, login and tokens

Zod validates the shape before bcrypt runs. Registration trims names, normalizes
email and keeps password whitespace. Bcrypt hashes include the salt and cost.
The verifier uses bcrypt.compare against the stored hash. At cost 12, hashing is
deliberately expensive. Bcrypt processes at most 72 bytes. A multi-byte character
can consume several bytes, so count UTF-8 bytes. See the
[bcryptjs documentation](https://github.com/dcodeIO/bcrypt.js#security-considerations).

Two requests can both see an email as available. PostgreSQL resolves this race
using the unique index. The service translates the matching uniqueness error
to HTTP 409. Other failures propagate. Both a missing account and a bad password
produce the same login error message. The execution times can still differ.

```text
Registration or login
    ├─ access token  -> Bearer header -> authenticate -> req.user -> protected route
    └─ opaque credential -> HttpOnly cookie -> refresh -> rotate
Password change -> increment token_version -> revoke every user session
Logout -> revoke one session -> clear its cookie
```

The access JWT contains readable claims. verifyToken checks its signature,
expiry, purpose, session ID and user claims. activeSession checks PostgreSQL.
A consumed refresh credential cannot be used twice. See section 19 for races.
Keep credentials, headers and response bodies out of logs.

Authentication answers who made the request. Authorization answers whether that
person may see the selected wallet. A caller can change the URL of a request.
Only the verified identity and the wallet's stored user_id decide ownership.

## 6. Try the HTTP API

Use an HTTP client that keeps request and response history private. Set its base
URL to http://localhost:3000/api/v1. Use a disposable account. The registration
body below shows field names. Substitute a fresh password locally.

```json
{
  "email": "student@example.org",
  "fullName": "PayFlow Student",
  "password": "<insert locally generated password>"
}
```

| Method and path | Input | Successful result |
| --- | --- | --- |
| POST /auth/register | email, fullName, password | 201, public user, access JWT and cookie |
| POST /auth/login | email, password | 200, user, access JWT and cookie |
| GET /auth/profile | Bearer access | 200, public profile |
| POST /auth/refresh | Cookie, Origin and CSRF header | 200, access JWT and rotated cookie |
| POST /auth/logout | Cookie, Origin and CSRF header | 200, session revoked and cookie cleared |
| POST /auth/change-password | Bearer access, currentPassword and newPassword | 200, confirmation |
| GET /wallet | Bearer access | 200, caller's wallet |
| GET /wallet/:walletId | Bearer access, wallet UUID | 200, owned wallet |

Try registering twice with different email capitalization. The second response
should be 409. Log in, set Authorization to Bearer followed by the access token,
then get the wallet. Repeat with another account and the first wallet's ID to
see 404. Use a malformed ID for 400. Omit authentication for 401.

An error body has an error object with code and message. Validation failures also
include field messages. Unknown internal failures use 500 and a generic message.
Read src/shared/middleware/validate.ts for safeParse and next(error). Express 4
needs rejected async operations forwarded to its error handler. The asyncHandler
wrapper handles this for controllers.

## 7. Money and TypeScript

In this project one rupee equals 100 paise. A balance of 105 represents ₹1.05.
Reading a BIGINT using pg usually yields the text "105". A TypeScript annotation
alone cannot convert it. The wallet repository checks Number.isSafeInteger before
the value enters the numeric API. formatPaise pads the digits and places the
decimal point two digits from the right. A balance of 5 becomes ₹0.05. The
formatted currency is for display. Keep the integer for calculations.

- A Promise<T> resolves to a T. An async transaction callback can return the
  user record. The wrapper returns that value after commit.
- A union such as 'completed' | 'failed' | 'pending' limits the accepted alternatives. Zod
  verifies untrusted data at runtime. A type assertion alone supplies no check.
- With strict null checking, a repository lookup can return null. A guard narrows
  the type before the service reads a field.
- An optional req.user models both public and authenticated requests. Middleware
  establishes the identity before protected handlers run.
- Bind user-supplied SQL values with $1, $2 and a separate parameter array.
  Never concatenate an email into SQL. The generated test database name is made
  entirely from a fixed prefix and a UUID with hyphens removed.
- Imports ending in .js point to the emitted JavaScript under Node's module
  resolution rules. Edit src and run the build to regenerate dist.

## 8. Read and run tests

Start with one request, then work outward.

```sh
npm test -- tests/auth-wallet.test.ts
npm test -- tests/integrity.test.ts
npm test -- tests/database.test.ts
npm test
```

Supertest runs the real Express middleware chain. Vitest creates each file's
database in tests/setup.ts before the app loads its configuration. The suite
checks current_database() and runs migrations. Teardown closes the pool, restores
environment values and drops only that generated database. A role without
CREATEDB will fail setup. Check database connectivity and permissions before
interpreting a suite that reports zero tests.

For every failure test, identify the state before the request, the expected HTTP
status and what must remain true afterward. A 500 alone cannot establish rollback.
A 401 alone cannot establish ownership checks. A retry test must also inspect the
stored balances. The existing transfer tests illustrate that difference.

## 9. Questions for review

1. Why does bcrypt run before BEGIN? The password hash can be computed without
   locks or a checked-out session. Keeping the transaction short leaves more
   connections available.
2. Why can an authenticated person get a 404? The service hides wallets outside
   their ownership, including the existence of those IDs.
3. Why is a database check useful after Zod validation? Another application,
   script or concurrent request can reach PostgreSQL without that validator.
4. Why might a query pass alone and fail in the suite? A cached environment
   variable, shared data or a leaked client can change the next file's conditions.
5. What happens if the wallet insert fails? PostgreSQL rolls back the user insert
   on the same connection. No successful registration response is issued.
6. Why check the session on every protected request? A correctly signed JWT
   can outlive its session. After logout the database rejects it immediately.
7. What would you verify before expanding transfers? Test contention, account
   ownership, exact retries, balanced ledger pairs and recovery from failures
   using the same database client throughout.

## 10. Password changes and concurrent requests

Trace changePassword in auth.service.ts and updatePasswordHash in
user.repository.ts. Imagine two devices submit the same current password
with different replacements. Both can pass bcrypt verification. The UPDATE
also compares the old stored hash. The first writer changes the hash and
increments token_version in one statement. PostgreSQL rechecks the second
writer's condition after the lock wait. Zero updated rows means the verified
credential has become stale. Only the winner's replacement can log in.

Access JWTs and session rows store the account version observed during login.
The server compares both with the user row. V014 also revokes sessions in the
password transaction. Requests that already passed authentication can finish.

V007 creates zero-balance wallets for older accounts missing one. The unique
user_id prevents a second wallet. GET /wallet now only reads. For an ID-specific
lookup the SQL checks both owner and wallet ID. A missing or foreign row gives 404.

## 11. Follow a transfer through M3

Read src/modules/transfers/validation/transfer.schema.ts, then the route,
controller, service and repository. The lock query is in the wallet repository.
Use tests/transfer-fixtures.ts to see how disposable accounts get opening funds.
A new real registration starts at zero.

With the existing /api/v1 prefix, POST /transfers accepts this shape.

```json
{
  "idempotencyKey": "practice-001",
  "toWalletId": "aaaaaaaa-1111-4111-8111-111111111111",
  "amountPaise": 2500,
  "description": "Lunch"
}
```

The example UUID stands for a recipient in the test database. The sender comes
from the authenticated identity. A caller-supplied source cannot redirect the
debit. Zod lowercases UUIDs, checks positive safe integers, trims the key and
normalizes blank descriptions to absent. This makes uppercase self-transfers
and conflicting retries detectable.

```text
authenticate -> throttle -> normalize -> commit reservation or match existing terms
  -> conflict -> 409
  -> BEGIN at READ COMMITTED
     -> lock participating wallets in UUID order
     -> lock the request and read its current state
          completed -> retrieve the original debit snapshot
          failed    -> retrieve the rejection
          pending   -> evaluate policy -> check recipient, currency, funds and range
                       rejected -> save failure and commit
                       accepted -> post both wallet updates and both entries
                                -> complete transaction and request
  -> commit with deferred checks -> release client -> send outcome
```

The sender receives the original transaction ID and their own balances.
Only the recipient ID appears in toWallet. In the database both sides have
snapshots. GET /transfers/:transactionId returns the payment from the caller's
perspective, with direction sent or received. An unrelated user receives 404.
GET /transfers?limit=10&offset=0 uses the same participant restriction. The
defaults are 20 and 0. Limit accepts 1–100 and offset accepts 0–100000.
Ordering uses created_at DESC and then id DESC to break ties. New payments may
shift later offset pages. Neither history endpoint returns balances or keys.

## 12. ACID, isolation and locking

Suppose two requests each try to spend 80 of the same 100 paise. Reading
the balance before locking could let both pass. With FOR UPDATE, one request
waits. Once the first commits, the second sees 20 paise and fails with 422.

| Property | Where to observe it |
| --- | --- |
| Atomicity | Rejecting the second ledger insert undoes the debit and credit together |
| Consistency | SQL rejects negative balances and mismatched completed transfer pairs |
| Isolation | PostgreSQL serializes writers to locked wallet rows. Independent wallets can proceed |
| Durability | After commit, PostgreSQL persists the transaction according to its durability settings |

A deadlock can occur if A holds wallet 1 and waits for wallet 2 while B holds
wallet 2 and waits for wallet 1. Both transfers order by wallet UUID before
locking. Even a payment in reverse takes locks in that same order. This reduces
deadlock risk. Keep locks short and perform every financial statement with
the same client. A database error should unwind through withTransaction.

Under READ COMMITTED, each command takes a fresh view of committed data.
The lookup happens in a separate command after the wallet lock. A waiting retry
can now see the preceding commit. The source lock also serializes requests that
specify different destinations for one key. See the PostgreSQL references on
[locking](https://www.postgresql.org/docs/16/explicit-locking.html) and
[constraint triggers](https://www.postgresql.org/docs/16/sql-createtrigger.html).

## 13. Double-entry bookkeeping and reconciliation

Suppose the sender has 10,000 paise and the recipient has 2,000. Moving
2,500 paise produces two rows under a single transaction ID.

| Wallet | Before | Entry | After |
| --- | ---: | ---: | ---: |
| Sender | 10000 | Debit 2500 | 7500 |
| Recipient | 2000 | Credit 2500 | 4500 |
| Total | 12000 | Net zero | 12000 |

Both amounts are positive. The side determines the direction. V008 checks
one debit against the source and one credit against the destination. Both
must match the transaction amount. A deferred trigger waits until commit
because an intermediate state can contain just the debit. A unique constraint
immediately rejects a second entry for the same side. V004 blocks ledger row
edits and deletions. Snapshot and amount bounds protect exact conversion to
the numeric API. Overflow rejects the entire transfer.

Reconciliation independently compares what the journal says happened with
stored balances. For each wallet, opening balance plus credits minus debits
must equal the current balance. The following read-only query shows the implied
opening value. Compare it against each fixture's known starting amount. A
nonzero value is expected for a funded test wallet.

```sql
SELECT w.id, w.balance,
       w.balance - COALESCE(SUM(CASE WHEN e.entry_type = 'credit'
                                     THEN e.amount ELSE -e.amount END), 0)
         AS implied_opening_paise
FROM wallets w
LEFT JOIN ledger_entries e ON e.wallet_id = w.id
GROUP BY w.id, w.balance;
```

The pair trigger checks accounting structure. Reconciliation can also find
an out-of-band balance change. Investigate differences before taking corrective
action. Preserve historical rows.

## 14. Idempotency and debugging exercises

Imagine the first payment commits and the connection drops before the client
receives 201. Retrying with the same key and same normalized payment returns the
stored payment. The debit snapshot gives the original after balance. Adding
the amount with BigInt reconstructs the original before balance exactly, even
after more spending. Reusing that key with changed details returns 409. Each
sender has a separate key space. After admission, a rollback leaves the key bound to the original terms.
A client unsure of the outcome should retain the original key and parameters.

Run the focused examples below. Each uses an isolated real PostgreSQL database.

```sh
npm test -- tests/concurrency.test.ts
npm test -- tests/ledger.test.ts
npm test -- tests/transfers.test.ts
```

1. Why hold a lock in the duplicate test? It forces four sessions to overlap.
   The test observes the database waiters before releasing them.
2. What proves a failed credit was atomic? Both balances match the opening
   fixture. The pending request survives and financial rows roll back. A retry can resume.
3. Why can a unique key alone give a poor client experience? It can reject
   the second insert while the client still needs the original receipt.
4. How can a ledger sum to zero yet describe the wrong payment? Equal amounts
   might affect the wrong wallets. Check both participant IDs and the amount.
5. How does the history test catch data leakage? It checks the full response
   shape for both participants and queries from a third account.

## 15. M3 · What survives an interruption?

Open the payment repository in src/modules/transfers/repositories and the transfer
service alongside tests/payment-probe.test.ts. Start with two wallets holding 100
and 0 paise. The client requests 25 paise under a key it generated before sending.

| Observation | Request | Balances | Entries | Effect of retry |
| --- | --- | --- | ---: | --- |
| Validation fails | Absent | 100 and 0 | 0 | Correct input |
| Admission commits and the process exits | pending | 100 and 0 | 0 | Execute the stored intent |
| PostgreSQL rolls back a credit error | pending | 100 and 0 | 0 | Check funds again under lock |
| Commit succeeds and the response is lost | completed | 75 and 25 | 2 | Return the sender receipt |
| A different payment tries to spend 90 from the remaining 75 | failed | 75 and 25 | 2 | Repeat the original rejection |

A payment request records the caller's intent. A transaction records the financial
posting. The request table can represent a missing recipient UUID. The transaction
table requires a real destination for transfers. This distinction lets the API
remember a rejection without inventing a financial transaction.

```mermaid
stateDiagram-v2
  [*] --> pending: reserve sender and key
  pending --> completed: commit posting and ledger
  pending --> failed: commit business rejection
  completed --> [*]
  failed --> [*]
```

A retry that finds pending can execute synchronously. An infrastructure error
leaves the last committed state in place. The API sends 503 for recognized
transient failures. Keep the exact same key and request when the outcome is
uncertain. A changed amount, recipient or normalized description under an
existing key returns 409. A different sender can use that same text independently.

### Two simultaneous requests

1. Both clients submit a request under the same key. PostgreSQL's primary key
   lets one insert the pending row. A conflicting insert waits for the first
   admission transaction to finish. ON CONFLICT DO NOTHING preserves the winner.
2. Both callers read the saved terms. A mismatched caller stops with 409. Among
   matching callers, either can enter the financial transaction first.
3. The first executor locks the wallets in UUID order, then locks the request.
   It creates a paired transfer and marks the request completed. The changes
   become visible together at commit.
4. The second executor reads completed after waiting and returns the original
   transaction ID. Five concurrent retries can all receive 201 for one debit.

Try the lost-acknowledgement test. It lets PostgreSQL execute COMMIT and throws
at the driver boundary before the service sees the reply. The API returns 503
while PostgreSQL already holds the completed result. Contrast that with the
deferred error test where PostgreSQL refuses COMMIT. Both HTTP responses require
the same recovery action. The persisted request tells the retry which path to take.

### Why store a failed decision?

Suppose a wallet has 5 paise and the sender tries to pay 20. PostgreSQL stores
failed and the original available amount. A later incoming payment brings the
balance to 55. A network retry of the old request still returns the first 422.
A user who intentionally wants to try again creates a new key. This change
prevents a delayed retry from spending newly received funds without a fresh decision.

### Reconcile the accounting

Walk through tests/reconciliation.test.ts. The two fixtures begin with 125
and 25 paise. The first wallet sends 15. Its duplicate request is replayed.
The recipient then sends back 3. The expected balances are 113 and 37.

```text
A     125 +  3 - 15 = 113
B      25 + 15 -  3 =  37
Total 150             150
```

If one extra paise is added to A and removed from B outside the journal, the
total remains 150. An aggregate check misses both errors. Comparing each wallet
with its opening plus signed entries reveals two discrepancies. V010 captures
the test funding on wallet creation. This gives the comparison an independent
starting point. A legacy wallet with an unverified opening reports unknown_opening.

Run this check as a database operator. Restrict access to its balance data.

```sql
BEGIN READ ONLY;
SELECT issue, record_id, expected_paise, actual_paise
FROM reconciliation_issues
ORDER BY issue, record_id;
COMMIT;
```

An empty result means the tested relationships agree at that snapshot.
A wallet_mismatch points to a wallet. A ledger_mismatch or payment_mismatch
points to a transaction. Investigate the supporting documents and immutable
entries before proposing a correction. The view performs no repair.

### Practice with the implementation

- In payment.repository.ts, why use a second SELECT after INSERT? A concurrent
  winner can commit during the wait. The next statement gets a fresh snapshot.
- In transfer.service.ts, why return a business error inside the transaction?
  The wrapper commits the durable failure first. Throwing it inside the callback
  would roll back the decision and allow an unintended new attempt.
- Why can an identical receipt be returned after later spending? The immutable
  debit row contains the historical sender balance. Reconstructing the before
  balance uses the original amount.
- Does pending mean money is reserved? It binds the key and terms. A retry checks
  then-current funds under the wallet locks. Recovery is driven by a caller retry.

```sh
npm test -- tests/payment-probe.test.ts
npm test -- tests/payment-upgrade.test.ts
npm test -- tests/reconciliation.test.ts
```

## 16. M4 · From payment to notification

Imagine A pays B 1,500 paise. The sender receives a 201 response after the
database commits. The recipient might see an empty notification list for a
moment. These two observations are compatible. The payment is final while
the notification can still be in transit.

```text
HTTP POST /api/v1/transfers
  -> processPayment on one checked-out PostgreSQL client
     BEGIN
       lock both wallets and the admitted request
       debit A, credit B, write the ledger pair
       complete the transaction and payment request
       V012 trigger inserts one payment_outbox row
     COMMIT ----------------------------------------> sender receipt
       |
       v
  worker:outbox ---- claim rows, release locks
       |                  ^
       | produce          | after ACK, mark published by lease ID
       v                  |
  Kafka topic payflow.payments.v1
       |
       v
  worker:notifications ---- validate and check against PostgreSQL
       |                       |
       |                       +--> invalid or exhausted -> dead letter
       +--> INSERT notifications ON CONFLICT DO NOTHING
       |
       +--> commit Kafka offset after either durable outcome

  GET /api/v1/notifications -> authenticated recipient's rows
```

A transactional outbox is a database table of messages waiting to be sent.
PostgreSQL rolls back the insert along with a failed financial commit. An
independent publisher cannot see that uncommitted row. If the broker is
unavailable, the payment can still commit. If PostgreSQL cannot save the
outbox row, the payment must roll back. Try tracing the deferred failure
in tests/payment-probe.test.ts before looking at the HTTP response.

Read migrations/V012__payment_outbox.sql alongside resolvePayment in
payment.repository.ts. A replay takes the existing completed branch and
performs no second transition. The unique transaction reference is another
guard against a second logical event. The event ID remains constant across
delivery attempts. A lease ID belongs to just one attempt.

Here is an illustrative wire value. Compare it with envelope in
src/shared/events/payment.ts. This is the complete set of allowed fields.

```json
{
  "eventId": "34998067-b51b-4149-bbf7-619900115edf",
  "eventType": "payment.completed",
  "schemaVersion": 1,
  "aggregateId": "2c4eeded-2410-4975-817a-852d56e53fde",
  "occurredAt": "2026-12-25T12:00:00.000Z",
  "payload": { "amountPaise": 1500 }
}
```

The aggregate is the payment transaction being described. The event ID
identifies the fact that it completed. The schema version tells readers
which fields to expect. Zod checks data at runtime since a TypeScript type
cannot guarantee the contents of a network message. The consumer matches
the event with the saved amount and timestamp, then looks up B through
the destination wallet. There is no recipient address for a producer to override.

## 17. Kafka fundamentals and competing workers

A broker stores records. KRaft manages cluster metadata. The local container
runs both roles. A topic is a named stream split into partitions. Each
partition is an append-only sequence with its own numbered positions
called offsets. Reading leaves records available until retention removes
them. A group records how far its consumers have progressed.

```text
                     payflow.payments.v1
partition 0   [0] [1] [2]           -> group member A
partition 1   [0] [1] [2] [3]       -> group member B
partition 2   [0] [1]               -> group member A
```

A consumer group assigns a partition to one member at a time. Rebalancing
redistributes work as members join and leave. A fourth member would have
no partition in this three-partition example. A different group has its own
positions. All notification instances should share the same KAFKA_GROUP.
The transaction UUID is the Kafka key. With unchanged partitioning, retries
for that transaction go to the same partition. Two payments from A may
land on different partitions. Always use the ledger for financial history.

The publishers coordinate in PostgreSQL independently of consumer groups.
Open src/modules/transfers/outbox.ts and trace one batch.

1. The due index locates unpublished work. FOR UPDATE SKIP LOCKED lets a
   second publisher select other rows instead of waiting on the first.
2. The UPDATE assigns fresh lease UUIDs and deadlines. The statement commits
   before the network call, freeing its connection and locks.
3. The producer sends each message with all in-sync replica acknowledgements
   requested. If no acknowledgement is confirmed, ready_at schedules a retry.
4. The final UPDATE must match the event ID and current lease ID. A delayed
   result from an old worker cannot overwrite the next worker's claim.
5. If a process disappears, the next claim can take over after the deadline.

Suppose Kafka accepts the first copy at partition 1 offset 17. The publisher
exits before updating PostgreSQL. A replacement sends the same event at
offset 18. This is **at-least-once delivery**. Both offsets describe one
business event. Deduplicating by offset would create two notifications.

In src/modules/notifications/repository.ts, persistNotification uses the
event ID as the notification primary key. Concurrent inserts contend on the
same unique index. One wins and the others do nothing. The receipt itself is
the durable record that processing succeeded. Keep it for as long as replays
are possible. A process-local Set would forget every ID on restart.

In consumer.ts, autocommit is disabled. The client message.commit() stores
the next position for that partition. After handling offset 17, the group
resumes at 18. A crash between the PostgreSQL insert and the offset commit
may repeat 17. The same unique key protects both crash windows.

## 18. Recovery and replay

Use the setup commands in section 1. Start both workers in separate terminals
alongside the API. The default topic has three partitions. Use the same
KAFKA_PORT in Compose and the workers. Stop workers with Ctrl+C.

```sh
npm run worker:outbox
npm run worker:notifications
npm run events:status
```

| Observation | What to check |
| --- | --- |
| Unpublished count and oldest age rising | Check worker logs, topic setup and broker health. Wait for retry or lease expiry |
| Published without a notification | Allow for normal lag, check group and dead letters, then investigate retention |
| invalid_event | Check the schema version, JSON and allowed fields |
| unknown_completion | Compare the event ID, transaction, timestamp and amount with the authoritative row |
| retries_exhausted | Check PostgreSQL availability, migrations and permissions before replay |
| Neither receipt nor quarantine can be saved | The offset stays uncommitted. Restore storage and watch the worker rejoin |

Use a restricted database session for investigation. Never print raw broker
data, auth tokens or account details to logs.

```sql
BEGIN READ ONLY;
SELECT topic, partition_id, record_offset, event_id, aggregate_id, reason,
       value_sha256, created_at
FROM notification_dead_letters ORDER BY created_at DESC LIMIT 20;

SELECT o.event_id, o.aggregate_id, o.published_at
FROM payment_outbox o LEFT JOIN notifications n USING (event_id)
WHERE o.published_at IS NOT NULL AND n.event_id IS NULL
ORDER BY o.published_at LIMIT 20;
COMMIT;
```

1. Verify the cause and fix it. Use the topic, partition, offset and digest
   for correlation. A malformed record may have no usable UUID. Investigate
   it within Kafka retention. Never invent a payment or guess an ID.
2. Confirm the original published event in the authoritative database.
   For one verified event, run `npm run events:replay -- EVENT_UUID` using
   its actual UUID. This local operator command sends the saved envelope
   with the original ID. It does not call the transfer endpoint.
3. Confirm a single recipient row and check the worker logs. The dead letter
   stays as evidence. A repeated replay can add Kafka records but leaves
   the receipt count unchanged. Never delete ledger rows or reset offsets
   to repair a single message.

### Read the tests as failure scenarios

```sh
npm test -- tests/kafka.test.ts tests/kafka-outage.test.ts
```

The ordinary suite isolates the failed connection on an unavailable socket
and then delivers through the real broker. For a live outage exercise, use
only a dedicated local Compose broker with no other users. Stop the workers.
In PowerShell run `docker compose stop kafka`, set
`$env:PAYFLOW_BROKER_DRILL='1'` and run
`npm test -- tests/kafka-outage.test.ts`. When the test confirms the offline
transfer, run `docker compose up -d --wait kafka` in a second terminal.
The same producer retries after recovery. Restore the broker even if the
test fails and clear the setting with `Remove-Item Env:PAYFLOW_BROKER_DRILL`.
Never remove either volume.

**Interview question.** Why can a notification arrive before published_at
is set? Kafka may expose the record to a consumer before the publisher's
next SQL statement. Consumer validation must allow this ordering.

## 19. Browser session lifecycle

Open [openapi.yaml](openapi.yaml) alongside src/modules/auth/routes/auth.routes.ts.
The browser remembers a refresh cookie. JavaScript holds the access token in
memory. The cookie is HttpOnly, so JavaScript cannot read it. SameSite Strict
expects the browser and API to be on the same site. Different ports still give
different origins. In development use http://localhost:5173 for the browser
and http://localhost:3000 for the API. Mixing localhost and 127.0.0.1 can
prevent cookie delivery.

```text
Login or registration
  -> PostgreSQL session S, digest of credential A
  -> Set-Cookie A + JSON access JWT with sid S

Refresh with A
  -> lock S -> consume digest A -> insert digest B -> COMMIT
  -> Set-Cookie B + short-lived access JWT

Another request with A
  -> lock S -> A already consumed -> revoke S -> COMMIT -> 401
  -> B and every access JWT for S now fail
```

Read rotate in session.repository.ts. A throw inside withTransaction would
roll back the revocation. Returning null first allows it to commit. The code
then throws an authentication error for Express. Another login on a second
device has a separate session and stays active. A password change revokes
both. JWT_ACCESS_EXPIRY defaults to 15m and cannot exceed it.
JWT_REFRESH_EXPIRY sets a fixed session lifetime, default 7d, maximum 30d.
Refreshing does not extend it.

For a future browser client, use this sequence.

1. Send a JSON POST to /api/v1/auth/login with email and password. Set
   credentials to include and X-PayFlow-CSRF to 1. Browsers attach Origin.
   Configure the server's BROWSER_ORIGIN exactly, without a trailing slash.
   A browser preflight checks permission to send the custom header. A hostile
   form cannot supply it. The value 1 is deliberately public.
2. Keep accessToken in memory. Send Authorization with the Bearer scheme on
   protected routes. Never put credentials in URLs, persistent browser
   storage, console logs, analytics or exception reports.
3. On a page reload or access expiry, send one POST /api/v1/auth/refresh
   with the cookie, Origin and custom header. Use an empty body or {}.
   Multiple pending requests should await one refresh. Coordinate across
   tabs too. A replay with the previous credential revokes this login.
   On uncertainty about a lost rotation response, require sign-in again.
   Stop retrying on a refresh 401. Avoid infinite refresh loops.
4. Use GET /api/v1/auth/sessions to see each active id, createdAt,
   expiresAt and current flag. DELETE /api/v1/auth/sessions/{sessionId}
   returns 204 on success and hides foreign sessions with 404.
5. POST /api/v1/auth/logout uses the same cookie and header checks as
   refresh. Clear the client access state. An offline browser cannot
   confirm server-side revocation. Check session status after reconnecting.

The local cookie is refreshToken with path /api/v1/auth. Production uses
__Host-payflow-refresh with Secure, root path and no Domain. The API must
run behind HTTPS. The browser attaches cookies automatically when eligible.
The API authenticates payment operations through the bearer header alone.
Avoid storing user input as executable markup in any future frontend.

## 20. A throttle and a fraud decision answer different questions

A throttle counts requests. A policy decision evaluates one admitted
payment. This distinction matters when a client hits Retry.

```text
POST transfer -> authenticate -> per-user request limit
     |                              |
     |                              +-> 429, wait Retry-After
     v
validate -> bind sender and key -> lock wallets and payment
   completed / failed -> reproduce original decision
   pending -> record policy snapshot
           -> blocked -> durable 422 PAYMENT_BLOCKED
           -> allowed -> business checks -> rejection or posting + event
```

Imagine a velocity limit of 100 paise in 60 seconds. Two simultaneous
payments of 60 paise arrive. Each might read zero previous spending if
the check ran before locking. In PayFlow, one request holds the source wallet
lock first. The second reads a fresh snapshot after waiting. Its calculation
is 60 + 60 = 120, so it is blocked. Equality at the threshold is allowed.
The same mechanism enforces the completed payment count and recent failed
attempts. Repeating a blocked key after the window closes returns the original
422. A genuinely new attempt requires a new key. A 429, 503 or lost response
calls for the same key and identical payment fields.

The audit records which policy ran and what it observed. An allow row means
the policy allowed processing. Insufficient funds can still result in a failed
payment. Inspect aggregate outcomes with a restricted operator account.

```sql
SELECT d.rule, p.state, count(*)
FROM fraud_decisions d JOIN payment_requests p
USING (source_wallet_id, idempotency_key)
GROUP BY d.rule, p.state;
```

Compare tests/fraud.test.ts with tests/security.test.ts. One asserts the
number of successful financial postings under overlap. The other checks
request counters and confirms that a delayed retry still returns the same
receipt. See [DECISIONS.md](DECISIONS.md#m5) for defaults, deployment
roles and trade-offs.

## 21. Local demo wallets

Use only a dedicated development database on loopback. Apply migrations
first. Use a local provisioning identity allowed to insert users and wallets
with opening balances. The normal API role intentionally lacks that grant.
The CLI requires NODE_ENV=development and PAYFLOW_DEMO=allow. It accepts
the local payflow or payflow_demo database and isolated test databases.
A name starts with a lowercase letter and has up to 32 lowercase letters,
digits or hyphens. Amounts are whole paise from 0 to 99999999.

On PowerShell, use a fresh password from your password manager at each
masked prompt. Run this from the project root in a development shell.
The secret is passed through a temporary environment variable to the child
process. Keep the terminal and local machine private.

```powershell
$env:PAYFLOW_DEMO = 'allow'
try {
  $first = Read-Host 'Password for sender@example.test' -AsSecureString
  $env:DEMO_PASSWORD = [System.Net.NetworkCredential]::new('', $first).Password
  npm.cmd run demo:wallet -- sender 50000
  if ($LASTEXITCODE -ne 0) { throw 'Sender creation failed' }
  $second = Read-Host 'Password for receiver@example.test' -AsSecureString
  $env:DEMO_PASSWORD = [System.Net.NetworkCredential]::new('', $second).Password
  npm.cmd run demo:wallet -- receiver 0
  if ($LASTEXITCODE -ne 0) { throw 'Receiver creation failed' }
} finally {
  Remove-Item Env:DEMO_PASSWORD -ErrorAction SilentlyContinue
  Remove-Item Env:PAYFLOW_DEMO -ErrorAction SilentlyContinue
}
```

The command prints the new account label and wallet ID. Login as sender,
then use the receiver wallet ID for a 1,500-paise transfer. The original
50,000 and 0 openings become balances of 48,500 and 1,500. Inspect the
notification under the receiver login once both workers have run. Reusing
a demo name fails at user uniqueness and never changes an existing balance.
Choose fresh aliases for another pair. V010 records openings independently
of ledger movements. There is no funding endpoint.

### Further checks

- Why keep consumed refresh digests? Deleting one immediately would make
  a replay indistinguishable from an unknown random value.
- Why can a trigger alone fail to protect history? Row triggers cannot stop
  every schema operation. Restrict ownership and TRUNCATE separately.
- Why is a rate limit insufficient for money? Two large transfers could
  stay below a request-count limit. A rolling amount limit considers value.

## 22. Read the browser client

Follow [the local setup](PROJECT_STATUS.md#run-the-wallet) first. The root
package owns Express, PostgreSQL and Kafka. The second lockfile in frontend/
pins the tools used to turn TypeScript, React components and Tailwind CSS
into browser assets. Anything compiled into JavaScript is public.

### Trace one read

```text
frontend/index.html
  -> frontend/src/main.tsx  (route and session gate)
     -> Wallet.tsx          (dashboard)
        -> useWallet.ts     (query)
           -> api.ts        (access token in this tab)
              -> GET /api/v1/wallet -> Express -> PostgreSQL
        <- Query cache <- { wallet }
     -> model.ts            (display integer paise as rupees)
```

- In `frontend/src/main.tsx`, `useSyncExternalStore` lets React follow
  the session in `frontend/src/api.ts`. The loading state prevents
  showing a sign-in form while a refresh is in flight. React Router
  maps /, /send, /history, /history/:id, /notifications and /profile.
  A static host must rewrite browser navigation to index.html.
- Read `frontend/src/Auth.tsx` alongside
  `src/modules/auth/controllers/auth.controller.ts`. React Hook Form
  captures fields and Zod rejects invalid inputs before a request. Express
  validates again and sets an HttpOnly cookie. The access token lives
  in a module variable. JavaScript never saves a JWT to browser storage.
- `frontend/src/Wallet.tsx` uses TanStack Query for server data. Query
  keys include offset and page size so the overview and full activity
  list have different entries. Balances and activity poll every 20 seconds
  while active. Notifications poll every 10 seconds. A receipt may arrive
  later because the outbox and consumer run independently. Check the
  workers if money moved but the receipt is late.
- `frontend/src/Profile.tsx` lists sessions and handles revocation and
  password changes. `frontend/src/shared.tsx` contains password fields,
  copy controls and request feedback. `style.css` and `Landscape.tsx`
  define the layout and SVG artwork.

### Why two locks?

1. Tabs share a refresh cookie. When two tabs restore together, the first
   holds `payflow-cookie` until the browser processes Set-Cookie. The
   second uses the rotated credential. A concurrent 401 within the same
   tab can reuse an already renewed token. An interruption marker makes
   an uncertain rotation require login. A generation change clears stale
   tabs and prevents an old request crossing to a new user.
2. Each sender wallet has a separate lock for the compare-and-save step
   in `frontend/src/Send.tsx`. This protects a confirmation against
   repeated clicks and competing tabs. Neither lock coordinates different
   devices. The durable guarantee for a given key comes from PostgreSQL
   and `src/modules/transfers/services/transfer.service.ts`.

### Trace a ₹10.25 payment

In `frontend/src/model.ts`, `paise` splits decimal digits and calculates
10 × 100 + 25 using BigInt. Conversion to a JSON number happens only
after the result is known to be a safe positive integer. `inr` uses
integer quotient and remainder. Avoid parsing a decimal as a floating
point number and rounding the product.

```text
edit -> review (new UUID) -> confirm -> save terms and key -> POST /transfers
  201 and receipt                -> success -> open detail
  definitive refusal             -> failure -> start a new payment
  429, timeout or lost response  -> pending -> explicit retry of saved terms
```

The TypeScript union `Stage` gives each screen only its required data.
Pending means the browser still needs a definitive result. A 429 gives
a wait time. A network failure can happen after COMMIT. On reload,
`resume` validates the saved terms. `samePayment` compares fields, so
reordering JSON properties cannot change the answer. Check the recipient
and amount before retrying. Clearing site data can discard the only
local copy of the key. Pending notes remain readable on this browser.
Avoid sensitive descriptions and shared profiles.

### Study the tests

Run `npm --prefix frontend test` for the DOM and amount checks in
`frontend/tests/wallet.test.tsx`. Then run `npm run build` and
`npm --prefix frontend run e2e` with PostgreSQL, Kafka and Chrome available.
`frontend/e2e/run.mjs` creates a disposable database and topic, starts
the API and workers and serves an isolated build on 127.0.0.1:5177.
Use a local development database account with CREATE DATABASE and a
broker that allows topic setup and cleanup. Never use production settings.

In `frontend/e2e/flows.mjs` find `route.fetch`. It forwards the payment to
the real API and drops the successful response before the page sees it.
After reload, the same request must resolve to the original transaction.
The SQL assertions in run.mjs check the ledger pair, total paise,
notifications, dead letters, outbox and reconciliation view. A success
screen alone cannot establish any of those invariants.

## 23. M6 · Follow a payment through the private deployment

Start with [the rehearsal](ops/RUNBOOK.md). Read
[the measurements](ops/MEASUREMENTS.md) beside the code. Treat every
opening and receipt as simulator data.

```mermaid
flowchart LR
  UI[Browser] -->|HTTPS| Edge[NGINX]
  Edge -->|API only| API[Express]
  API -->|atomic commit| PG[(PostgreSQL)]
  Publisher -->|claim and finish| PG
  Publisher --> Broker[Kafka]
  Broker --> Consumer
  Consumer -->|deduplicate and store| PG
  Grafana --> Prometheus
  Prometheus -->|scrape| API
  Prometheus -->|scrape| Publisher
  Prometheus -->|scrape| Consumer
```

### Read a graph from right to left

1. Open the p95 panel. In `ops/wallet.json` locate histogram_quantile.
   The expression first takes the rate of each cumulative bucket, then
   adds matching bucket limits, then estimates the 95th percentile. A
   histogram preserves information that an average hides. Summing replica
   p95s would lose the underlying request distribution.
2. Find the fixed upper bounds in `src/shared/metrics.ts`. A 120 ms response
   increments every bucket whose limit is at least 0.12 seconds. The histogram
   counts events over the lifetime of one process. A scrape records those
   counts at one instant. A rate uses consecutive scrapes and handles resets.
   Pay attention to milliseconds in k6 versus seconds in Prometheus.
3. Trace `src/app.ts` from observer registration to /ready, the router and
   error handler. Closing the response updates the counter. A close before
   completion gets its own bounded status. A transfer ID in a metric label
   would create an ever-growing set of series. Use status classes for the
   graph and the authenticated activity view for individual receipts.
4. Inspect `src/shared/database/transaction.ts`. PostgreSQL can receive
   COMMIT before a socket closes. The helper marks an uncertain acknowledgment
   separately, retires the connection and rethrows. A commit counter includes
   decisions and sessions. A business rejection can commit a durable refusal.
   Count actual money movements through the journal and transactions.
5. Review `src/cli/events.ts` and `src/modules/notifications/consumer.ts`.
   A healthy broker connection can be idle. A stalled reader also makes
   no progress. Check scrape success, the age of the oldest unconfirmed row,
   broker offsets and missing receipts together. Both workers can restart
   without introducing a new payment request.
6. Look at `tests/operations.test.ts` and `tests/monitor-role.test.ts`.
   The first puts a made-up identifier in a URL and forces rollback. The
   second checks that readiness, failures and durable progress are separate.
   Follow `ops/verify-monitoring.mjs` to see how a dashboard can be tested
   through Grafana's datasource proxy using a deadline.

### Reason about the load test

A virtual user executes a sequence of requests. Shared iterations distribute
a fixed number of operations among those users. A faster virtual user may
perform more iterations. The shared iteration index produces distinct
keys in the parallel case. In the retry case every request uses one key.
Open `ops/load.js` and predict the number of successful HTTP responses,
then predict the number of SQL payments. Check the answers in
`ops/drill.mjs`, functions load and verify.

In the competing case each 750-paise attempt is individually affordable
against 1,000 paise. After one commit only 250 paise remain. Five competing
requests must fail. A valid test needs both the HTTP decisions and durable
evidence of the exact business reasons. Reconciliation alone cannot detect
a second balanced payment mistakenly accepted under another key.

The policy example distinguishes durable refusals from request throttling.
Observe the two rule decisions after twenty successes. The next two calls
hit the deliberately lowered drill limit. The actual bucket can be checked
in `src/shared/middleware/security.ts`. The money rules run inside the
transaction under the original wallet locks. A 429 can be retried later
with unchanged terms and the same key.

### What a failed connection tells you

Find `route.fetch` in `frontend/e2e/flows.mjs`. It allows a real commit and
discards the response. Compare that with stopping PostgreSQL before the
request in `ops/drill.mjs`. Both callers lack a usable receipt. Only the
first attempt moved funds. Retrying the original terms and key safely
resolves either case. A broker outage then exercises a third boundary.
The payment has committed while the notification can still be missing.
The durable outbox retains the event until broker acknowledgment.

### Release exercise

Read the job in `.github/workflows/verify.yml` from the two lockfiles to
the compressed release. In Dockerfile locate the last COPY in each stage.
Which stage can read the migration files? Which processes receive signing
keys? Trace them in `ops/entry.cjs` and `ops/production.yml`.
Check `ops/init.sh`, `ops/create-roles.sql`, `src/cli/migrate.ts` and
`ops/grants.sql` to distinguish provisioning, schema changes and runtime
permissions. A role that owns tables can grant itself further privileges.
The API login should have only the grants needed by existing operations.

Read `ops/restore-drill.sh` before running it. A valid archive must restore
in a separate database and pass independent financial checks. Compare
currency totals and ordered entry fingerprints against a quiet source.
A fingerprint detects accidental changes. A privileged actor could replace
both the archive and a locally stored fingerprint. Protect evidence and
archive storage separately. Avoid manually changing ledger rows when a
difference appears. Preserve the snapshot and investigate the discrepancy.


## M7 · Funding and compensation

Start in src/modules/operations/routes.ts and trace topUp and receive in
service.ts. The provider interface in provider.ts describes a contract checked
by TypeScript. Zod also checks values at runtime. Why does the route use raw
bytes before express.json? Reformatting JSON changes the signed message.

Open migrations/V016__funding_and_returns.sql beside tests/operations-money.test.ts.
Start with 100 paise, return 40, then submit ten requests for 30. Only two
can fit. Follow postOperation into settle in
src/modules/transfers/services/transfer.service.ts. The outer caller owns
the transaction. Find the original debit, new credit, new receipt and
outbox event. Compare with a failed return and its saved decision.


## M8 · Merchant checkout

Trace createOrder, confirm and dashboard in src/modules/merchant/service.ts.
Read migrations/V017__merchant_checkout.sql for single_settlement and
queue_merchant_event. Race two customers in tests/gateway.test.ts.
What happens if the second customer saw an open order a second ago?
Compare that with a retry from the winner using the same UUID.
In src/modules/merchant/delivery.ts find the lease predicate on the final
UPDATE. Explain why the receiver can still see two HTTP requests.
frontend/src/Merchant.tsx displays server receipts. The key in
frontend/src/Commands.tsx survives uncertain responses.


## M9 · Operators and Redis

See src/shared/redis.ts for bucket and queueHealth. Trace the wait value into
src/shared/middleware/security.ts. The shared counter test is tests/redis.test.ts.
What does losing a bucket change? Compare that with losing a payment request.
In src/modules/operator/routes.ts follow review through SET LOCAL ROLE.
Read replay_dead and reconcile_now in migrations/V018__operator_reviews.sql
and then tests/operator.test.ts. Look for an intentional mismatch surviving
two reads. src/cli/reconcile.ts records checks on a timer. Trace the issue
count through src/shared/metrics.ts to ops/alerts.yml and the operator screen
in frontend/src/Operator.tsx.


## M10 · Payment Reliability Lab

Follow scenario in ops/reliability.mjs and the discarded response in
ops/drill.mjs. Why verify notifications separately from publication?
Inspect the nine checks, then compare the burst percentiles with the sustained
k6 traffic in ops/traffic.js. Look for rejection versus infrastructure counters.
In tests/concurrency.test.ts find the held wallet lock. Open admitPayment
in src/modules/transfers/repositories/payment.repository.ts. Which historical
rows make an early replay safe? Follow the validated results from
src/modules/operator/lab.ts into frontend/src/Lab.tsx.


## React workspaces and portfolio

Trace the browser retry in frontend/src/Commands.tsx, CommandButton.submit,
then frontend/src/api.ts and src/modules/operations/service.ts, topUp.
Compare the original amount with the retry body in
frontend/tests/operations.test.tsx. Why would generating a fresh UUID on
reload be dangerous even if the server enforced uniqueness?

In frontend/e2e/flows.mjs follow the checkout through sign-in and a partial
refund. frontend/src/Funding.tsx renders Timeline from the successful returns.
Check the difference between the original payment and the current net in
frontend/src/Merchant.tsx. The buyer and merchant see different perspectives
on the same transaction. frontend/src/Lab.tsx renders a report read by
src/modules/operator/lab.ts. Neither has a path to a shell or Docker.


## Release engineering audit

Read src/modules/operations/service.ts, receive, then the racing-intent
test in tests/operations-money.test.ts. Why does locking one intent
leave a race across different intents? Trace how a zero insert count
becomes a rollback in src/shared/database/transaction.ts.

Compare ops/grants.sql with tests/roles-demo.test.ts. Adding a column
grant cannot narrow an existing table grant on its own. In
tests/reconcile-worker.test.ts compare the one-shot error, drift and
clean exit codes in src/cli/reconcile.ts. A failed query provides no
evidence that the ledger reconciled. For client routing see
frontend/src/model.ts, checkoutDestination, frontend/src/main.tsx and
frontend/tests/operations.test.tsx.


## Hosted checkout sign-in regression

The authenticated router handles registration completion, but the link
back to sign-in can itself point to the validated checkout path. See
frontend/src/Auth.tsx. In frontend/e2e/flows.mjs the registration and
login forms share labels. Wait for each heading before filling credentials
and check the browser URL, login response and checkout GET separately.


## Five-minute k6 workloads and recovery evidence

In ops/reliability.mjs compare scenario, snapshot and verify with
ops/traffic.js, handleSummary. The former measures end-to-end HTTPS and
checks differences in authoritative SQL counts. The latter measures repeated
HTTP requests across four independent pairs inside Docker. Explain why
a 116 ms payment can coexist with over two minutes of broker recovery,
and why CPU percentages above 100 are plausible on the eight-thread host.
Use the [resource table](ops/RELIABILITY.md#third-run-with-sustained-traffic)
to distinguish sample peaks from service capacity.
