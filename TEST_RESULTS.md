# M1 remediation and M2 verification · 25 December 2026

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
