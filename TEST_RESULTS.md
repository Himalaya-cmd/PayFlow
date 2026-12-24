# Verification record

Local Windows run with Node.js 24, Docker Compose and PostgreSQL 16.15.
PowerShell used npm.cmd for the npm scripts. The application connects on localhost
port 5434. Vitest used real PostgreSQL for all five files.

| Command | Observed result |
| --- | --- |
| `docker compose up -d postgres` | Started the existing service with Docker engine access |
| `npm run db:migrate` | Applied V005 and later V006 to the existing V001–V004 database. A repeat found zero pending |
| `npm run db:migrate:status` | V001 through V006 applied, pending list empty |
| `npm run build` | TypeScript exited 0 |
| `npm run lint` | ESLint exited 0 for src |
| `npm test` | 5 files, 50 passed, 0 failed, 0 skipped |
| `git diff --check` on the implementation commits | Passed |
| Read-only PostgreSQL check after the tests | Six migration records, zero databases matching the temporary test naming pattern |

## Coverage

| Test file | Passed | Evidence |
| --- | ---: | --- |
| tests/app.test.ts | 1 | Health response |
| tests/database.test.ts | 14 | Pool connectivity, commit, rollback, release and schema metadata |
| tests/integrity.test.ts | 4 | Failed DDL, retry, aborted commit, savepoints, constraints, immutable ledger and connection eviction |
| tests/auth-wallet.test.ts | 19 | HTTP, password hashing, duplicate race, tokens, profile, wallet ownership and forced registration failure |
| tests/transfers.test.ts | 12 | Existing ledger and balance tests, replay, validation, authorization and two 501 contracts |

## Failures and fixes

- Baseline compilation passed. Lint reported 17 errors, mainly unused or unsafe
  transfer code and unused pool state. The final run passed without relaxing rules.
- V003 installed a timestamp trigger on a table missing its target column.
  V005 repairs it. The integrity suite now executes a real status update.
- The first combined test run executed 12 transfer tests and failed four suites during
  setup. A reused Vitest worker retained a dropped database name. The setup restores
  the environment, checks the active database and owns cleanup. The next full run
  passed 46 tests. Four more checks brought the final total to 50.
- Express validation previously rejected a promise outside the error handler.
  Invalid requests now complete with 400. Business-rule failures use the existing 422
  contract. PostgreSQL returns BIGINT as text, so replay and balance checks now
  compare exact integer values.
- A temporary SQL migration deliberately divides by zero. The suite verifies the
  preceding table creation disappeared, the version stayed pending, and retry succeeded.
  A separate test forces PostgreSQL to refuse wallet inserts and checks the user is absent.
  A mock simulates rollback transport failure only. Other database tests use real SQL.

## Environment and limits

Tests require a local role with CREATEDB and access to pgcrypto. Each suite creates
a randomly named database. The development database is the initial connection for
database administration. Tests run their fixtures in the generated databases.
Vitest prints a Vite CommonJS deprecation warning. No production deployment, load
test or simultaneous transfer stress test was part of this run. Passing 501 checks
confirm placeholder behavior only.
