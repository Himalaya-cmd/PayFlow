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
algorithm. Validate configuration before accepting requests. Maintain the existing
body and cookie contract for refresh. V007 adds a version check against PostgreSQL for each
authenticated request. This costs a database read. It gives password changes an
immediate effect on subsequent access and refresh checks. A conditional update
matches the previously verified hash and increments the version in one statement.
This avoids holding a row lock while bcrypt runs. Requests already authenticated
can finish. Per-session revocation remains an M5 decision.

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
- **Idempotency.** The source lock serializes all requests that share a source.
  A separate lookup after locking uses a fresh READ COMMITTED snapshot. A unique
  constraint on (source_wallet_id, idempotency_key) backs the protocol. This avoids
  an insert-before-lock strategy that could acquire foreign key locks in opposing
  orders. Independent wallets may use the same key. This serializes hot wallets.
- **Matching and failure.** Trim keys and descriptions, treat a blank description
  as absent and compare the canonical destination, integer amount and description.
  A committed match returns 201 with the original transaction ID and sender snapshot.
  Reconstruct the before value with integer addition. A mismatched request returns
  409. Validation and rollback leave no reservation. Retry an uncertain outcome
  with the same key and parameters. A new key authorizes a new payment.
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
