# M1 design decisions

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
body and cookie contract for refresh. Stateless verification keeps M1 small but
makes immediate revocation a separate design decision.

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

Keep existing transfer creation working. Fix the expression comparing BIGINT
amounts, read both locked wallets on the transaction client, and let the wrapper
roll back on failure. A failed-status write on an aborted client can obscure
the original error and is rolled back with the rest of the transaction. Additional
transfer capabilities, infrastructure and production hardening require separate review.
