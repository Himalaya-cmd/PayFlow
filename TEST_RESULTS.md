# M3 verification

The full run passed **86 tests across 10 files** on PostgreSQL 16.15. All suites
ran on isolated PostgreSQL databases. There were zero failed or skipped tests
in the final run. Vitest reported the Vite CommonJS deprecation warning.

| Command | Observed result |
| --- | --- |
| `docker compose up -d --wait postgres` | Existing development service healthy after Docker Desktop restarted |
| `npm run build` | TypeScript passed |
| `npm run lint` | ESLint passed for src |
| `npm run db:migrate` | Applied V009–V011 over V008. Repeat found zero pending migrations |
| `npm run db:migrate:status` | V001–V011 applied, zero pending |
| `npm test` | 86 passed in 49.34 seconds |
| `git diff --check` | Passed for implementation changes |

### Test coverage

| Suite | Passed | What the run exercised |
| --- | ---: | --- |
| app | 1 | Health |
| auth-wallet | 19 | Registration, authentication, revocation, access control |
| database | 14 | Pool, transactions and schema |
| integrity | 4 | Rollback, aborted transactions, savepoints, client eviction |
| ledger | 14 | Paired postings, mutations and legacy constraints |
| transfers | 12 | Sender receipts, validation, conflict, privacy, pagination |
| concurrency | 9 | Controlled duplicate overlap, competing spends, opposing directions, rollback, overflow |
| payment-probe | 10 | Terminal decisions, SQL transitions, conflicting terms, connection recovery and commit uncertainty |
| payment-upgrade | 1 | Completed M2 receipt import and unknown historical funding |
| reconciliation | 2 | Test openings, drift, unmatched payment and incomplete ledger pair |

### Failure and recovery evidence

- A PostgreSQL trigger aborted the credit entry with SQLSTATE 40001 after the
  debit. A separate deferred trigger rejected the final commit. Both cases
  left the original balances, a pending request, zero transactions and zero
  ledger rows. Five simultaneous retries of the first example produced one
  10-paise payment with five identical receipts.
- The acknowledgement test sent a real COMMIT before injecting an ECONNRESET
  at the driver boundary. It observed 503, a completed row, balances 75 and 25
  and an unchanged transaction ID after replay. The pool restart test closed
  connections between admission, execution and replay. These are controlled
  fault injections on local PostgreSQL.
- One test funded an initially underfunded sender after a 422. Matching retries
  returned the original failure snapshot. A changed amount produced 409 and
  a deliberate fresh key succeeded. SQL tests rejected invalid transitions,
  removal, altered terms, duplicate links and an unrelated transaction.
- The M2 tests still exercise every original scenario. Distinct rejected attempts
  use separate keys because rejection now commits. The tests additionally check
  409 for a changed rejected payment, pending state after rollback, and success
  using a key first sent with malformed input. The duplicate gate uses FOR NO
  KEY UPDATE so admission can finish its foreign-key check before all four
  financial writers queue on the controlled row.
- Read-only reconciliation matched funded fixtures at 113 and 37 paise, then
  detected two offsetting one-paisa changes despite a conserved total. A
  rollback-only fixture exposed an incomplete pair and a missing completion
  record. The legacy upgrade preserved two 25-paise balances, two 10-paise
  entries and the original transaction ID. Both openings were flagged for review.

### Verification environment

Before migration the development database had eight versions and zero wallets,
transactions and ledger entries. Afterward it had eleven versions, zero payment
requests, zero financial rows and zero reconciliation issues. There were zero
remaining test databases. The populated upgrade fixture and fresh databases
provided the historical and financial checks.

During development the initial reservation failed because PostgreSQL inferred
different types for one placeholder. Explicit parameter casts fixed the conflict.
An early test double for a connection checkout timed out, so the rollback test now raises a real PostgreSQL
serialization error. A malformed SQL fixture delimiter and a missing test import
were corrected. Docker Desktop was stopped when work resumed. The first focused
rerun failed at connection setup. After restart all 12 focused checks and the full
suite passed. The earlier M2 results below are historical.

---

## M1 remediation and M2 verification · 25 December 2026

Local Windows run using npm.cmd, Node.js 24, Vitest 2.1.9, Docker Compose and
PostgreSQL 16.15. The audit baseline was f35d1c6. Source and test commits
are 626f823, 4e39059 and 830f5bb.

## Executed checks

| Command | Result |
| --- | --- |
| `docker compose up -d --wait postgres` | Healthy. Docker inspection verified the same payflow_postgres_data volume and 127.0.0.1:5434 |
| `npm run db:migrate` | Applied V007 to development, then V008 after isolated SQL checks |
| `npm run db:migrate:status` | V001 through V008 applied, no pending files |
| `npm run build` | Passed strict TypeScript source compilation |
| `npm run lint` | Passed ESLint for src |
| `npm test` | M1 gate passed 50/50 before starting M2. Final suite passed 73/73 across seven files in 48.35 seconds |
| `git diff --check f35d1c6 HEAD` | Passed on the implementation commits |

Final run had zero failed and zero skipped tests. Vitest still reports the Vite
CommonJS deprecation warning. The application build covers src. Vitest executes
test files separately. There was no production load or failover exercise.

## What the tests proved

| File | Passed | Behavior exercised |
| --- | ---: | --- |
| app.test.ts | 1 | HTTP health |
| auth-wallet.test.ts | 19 | Registration rollback, credentials, concurrent password changes, stale JWT rejection, wallet read ownership and no implicit creation |
| database.test.ts | 14 | Pool, release, commit, rollback, schema and constraints |
| integrity.test.ts | 4 | Failed DDL and retry, aborted commit, savepoints, SQL restrictions, simulated rollback transport failure |
| transfers.test.ts | 12 | Payment responses and balances, ledger, conflicts, validation, participant-only detail and paginated history |
| concurrency.test.ts | 9 | Forced rollback, retry, authorization, range, mixed-case UUIDs, currency, races, privacy and conservation |
| ledger.test.ts | 14 | Direct SQL failures, mutation prevention, upper limits and migration preflight on legacy data |

The original transfer fixtures reset balances while keeping old ledger rows.
Every new test now inserts its own funded wallets. No HTTP funding route exists.
The duplicate race held a wallet lock until pg_stat_activity showed four waiting
sessions. Four matching requests returned one receipt and one ledger pair.
Eight 30-paise spends against 100 paise produced three committed payments,
five rejections and balances of 10 and 90. Opposite-direction payments using
the same key completed independently. Conflicting requests produced 201 and 409.

A test-only wallet constraint rejected the credit update after debit. Another
constraint rejected the credit ledger insert. Both left the original balances
and zero transaction or ledger rows. Each retry then succeeded with the same key.
The receipt test confirmed an identical replay after a later spend changed the
current balance. Direct SQL attempts tested invalid pairs and immutable history.

## Database evidence

The existing development schema had zero wallets, transactions and ledger
entries at the financial preflight. The migration retained the named volume.
Each suite also applied all migrations on a fresh isolated database. A separate
legacy schema exercised V007 with a missing wallet and a 77-paise balance, then
verified that V008 rejected a completed transfer with no entries without rewriting
the data. After the full run, development still had zero transaction and ledger
rows, eight migration records and zero temporary test databases.

Tests require CREATEDB on the local instance. The final tracked file check found
no matches for the local database password or signing keys. The committed example
has empty credential fields.
