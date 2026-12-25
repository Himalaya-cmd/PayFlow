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
