# Study PayFlow from an HTTP request to a database row

Start with [PROJECT_STATUS.md](PROJECT_STATUS.md) for scope and
[TEST_RESULTS.md](TEST_RESULTS.md) for evidence. Read each section with the named
files open. [DECISIONS.md](DECISIONS.md) records the trade-offs.

## 1. Run a local copy

Use Node.js 20 or newer, npm, Docker Compose and a local PostgreSQL role allowed
to create databases. Run commands from the repository root. If you already have a
working local .env, keep it private. For a fresh checkout, copy .env.example to .env using
the names below. Use a new database password and two independent random JWT keys.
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

```sh
npm ci
docker compose up -d postgres
docker compose ps
npm run db:migrate
npm run db:migrate:status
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
The integration suite requires permission to create temporary databases.

## 2. Find your way through the modular monolith

One Node process serves multiple business modules. One PostgreSQL database owns
the durable state. The folders let you follow one operation without reading the
entire program.

```text
src/
  index.ts                    process startup
  app.ts                      middleware, routes, error conversion
  cli/migrate.ts              migration command
  modules/
    auth/                     account, login, JWT middleware and profile
    wallets/                  owner reads and balance conversion
    transfers/                payment, scoped replay and participant history
  shared/
    config/                   dotenv and Zod startup checks
    database/                 pool, transactions, migration runner
    errors/  logging/         HTTP error classes and Pino
    middleware/               validation and Express async wrapper
    utils/crypto.ts           password and token operations
migrations/                   ordered database changes
tests/                        HTTP and PostgreSQL verification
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
       COMMIT
  -> generateTokens -> cookie + 201 JSON

Any failed insert -> ROLLBACK -> release client -> Express error handler
```

Find this flow in src/modules/auth/routes/auth.routes.ts, the register controller
and src/modules/auth/services/auth.service.ts. Both repository calls receive the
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
    └─ refresh token -> body or HttpOnly cookie -> refresh -> new pair
Password change -> increment token_version -> previous pair rejected
Logout -> browser clears refresh cookie
```

A JWT contains readable claims. Keep the signing keys private. In
src/shared/utils/crypto.ts, verifyToken selects the appropriate key, checks the
signature and expiration, then checks the subject UUID, email, expiry and purpose.
An access token identifies the user to the API. Refresh credentials have a separate
purpose and a longer lifetime. A new pair does not invalidate previous tokens.
The cookie has HttpOnly, SameSite=Lax and Secure in production. The JSON response
also includes the refresh credential for existing API clients. Avoid storing or
logging the response body in tracing systems.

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
| POST /auth/register | email, fullName, password | 201, public user and token pair |
| POST /auth/login | email, password | 200, user and token pair |
| GET /auth/profile | Bearer access | 200, public profile |
| POST /auth/refresh | refreshToken in body or cookie | 200, token pair |
| POST /auth/logout | Optional refresh credential | 200, cookie cleared |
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
- A union such as 'access' | 'refresh' limits the accepted alternatives. Zod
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
6. Why can logout leave a token usable? Verification checks signed claims and
   expiry plus the account version. A copied token survives cookie deletion until expiry or password change.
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

Access and refresh tokens carry the version observed during authentication.
The middleware compares it against the database on protected requests. Refresh
also checks the version before signing a new pair. Pre-upgrade tokens lack this
claim, so sign in again. A password change invalidates earlier credentials
for subsequent checks. Requests that already passed authentication can finish.
Logout clears the browser cookie. Per-device revocation is separate M5 work.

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
authenticate -> normalize -> commit reservation or match existing terms
  -> conflict -> 409
  -> BEGIN at READ COMMITTED
     -> lock participating wallets in UUID order
     -> lock the request and read its current state
          completed -> retrieve the original debit snapshot
          failed    -> retrieve the rejection
          pending   -> check recipient, currency, funds and range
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
