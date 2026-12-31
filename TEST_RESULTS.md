# M6 production readiness verification

The [GitHub workflow](https://github.com/Himalaya-cmd/PayFlow/actions/runs/52366504849) succeeded on
`159c89d60376f079d28e9fdd97658d681eb94026`. Both suites, Playwright, PostgreSQL, Kafka,
the release rehearsal and restore passed on Ubuntu. The run uploaded a
90,745,486-byte artifact with both SHA-tagged images and the checksum.
See ops/MEASUREMENTS.md for the independent runner checks.

At the reviewed browser checkpoint the repository had 105 tests. The
rehearsal used Docker Desktop and separate schema, browser and outage
fixtures. Development volumes and personal accounts were outside the drills.
Exact workload inputs, timings and SQL assertions are in
[measurements](ops/MEASUREMENTS.md). See the [rehearsal](ops/RUNBOOK.md)
for the Compose arguments and local dependencies.

| Verification | Observed result |
| --- | --- |
| npm run build and npm run lint | Both passed after removal of one redundant wallet row cast |
| npm run db:migrate:status | V001 through V015 applied, none pending. Fresh rehearsal executed migrations and runtime grants. Restart rechecked the same history |
| npm test | 107 passed in 17 files, 0 failed, 0 skipped, 169.82 seconds with real PostgreSQL and Kafka |
| npm --prefix frontend run typecheck, lint, build | All passed. Rollup stripped two Zod comment annotations during bundling |
| npm --prefix frontend test | 12 passed in 1 file in 8.58 seconds, 0 failed or skipped |
| npm --prefix frontend run e2e | Full real Playwright scenario passed. Browser reconciliation found one posting pair, one receipt and 50,000 paise conserved |
| npm audit in both packages | Both reported zero vulnerabilities after the updates. The backend production-only audit was also clean |
| Docker multi-stage builds | Both passed. Private stack started with all eight persistent services healthy. Migration and topic commands exited zero |
| node ops/https-smoke.mjs | Passed with the ephemeral local certificate pinned. Verified HTTPS account creation, CSP, HSTS, metrics boundary, Secure HttpOnly Strict host cookie and reload |
| node ops/drill.mjs load | 94/94 checks, exact HTTP thresholds and ledger assertions passed |
| node ops/drill.mjs recovery | PostgreSQL offline, Kafka unavailable, both worker restarts and same-key recovery passed |
| node ops/verify-monitoring.mjs | Three healthy scrapes, two ready workers, empty queue and all ten authenticated dashboard panel queries verified |
| ops/restore-drill.sh and ops/check.sql | Restored into a new probe. 104 payments, 208 entries, 104 receipts, INR 17,000 paise. Zero reconciliation issues, unpublished events or dead letters |

The browser suite drops a response after a real financial commit, reloads
the page and retries the original request. Its PostgreSQL check found one
debit and credit pair. Kafka tests also cover abandoned claims, stale leases,
receiver restart, poison events and repeated delivery. The isolated k6
rehearsal uses a separate database. Never add its fixtures to the browser totals.

### Engineering corrections

The first production audit reported one high-severity Zod finding. Zod 4
required pre-transform defaults and the updated validation type. Backend
development tooling initially reported 13 findings including four critical.
The Vitest and TypeScript ESLint updates left a transitive cross-spawn
advisory, which the compatible lockfile fix cleared. The upgraded linter
detected a redundant type assertion. The wallet query already specifies
the record type. The existing missing-row guard remains in place.
Vitest warns about future native config loading for the CommonJS package.
The current loader completed the suite.

Other fixes during rehearsal covered a private certificate probe, response
threshold counters, the worker recovery observation window and Windows
standard input during shell restore. Consult [the drill log](ops/MEASUREMENTS.md).
These checks do not quantify resource exhaustion, failover time, or
production capacity. The audit covers npm dependencies. A separate base
image review remains a release responsibility.

# Wallet frontend verification

The baseline was 74d1957. These checks used the real Express app,
PostgreSQL and Kafka. All commands below are relative to the repository root.

| Command or check | Final result |
| --- | --- |
| `docker compose up -d --wait postgres kafka` | Both services available |
| `npm run db:migrate:status` | 15 applied, zero pending. No schema change for this release |
| `npm run build` and `npm run lint` | Backend passed both |
| `npm test` | 105 passed in 15 files in 165.13 seconds, zero failed or skipped |
| `npm --prefix frontend run typecheck` | Passed |
| `npm --prefix frontend run lint` | Passed |
| `npm --prefix frontend test` | 12 passed in one file in 14.94 seconds, zero failed or skipped |
| `npm --prefix frontend run build` | Passed. Vite 7.3.8 emitted a 145.58 kB gzipped JS bundle |
| `npm --prefix frontend run e2e` | One Playwright scenario, all five browser checkpoints and the final SQL checkpoint passed |
| Development database after browser cleanup | Zero reconciliation issues and zero remaining payflow_test databases |
| `git diff --check` | Passed with Git line-ending notices on Windows |

## What the Playwright run verified

1. Mobile sign-up, zero opening wallet, HttpOnly SameSite Strict refresh
   cookie and responsive width.
2. Funded sender login, two concurrent tab restores and session listing.
3. Insufficient funds and fraud rejection with distinct feedback.
4. A real 429, a lost response after a 201, reload, double-click retry,
   stale confirmation in the second tab, history, detail and recipient
   notification from the real relay and Kafka consumer.
5. Revocation observed on a live device and reload, cross-tab logout,
   password change and login with the new password.
6. The isolated database held one ₹10.25 transfer, two ledger rows and
   one notification. Wallets still totaled 50,000 paise. The outbox had
   zero unpublished entries. No dead letters or reconciliation issues.

The browser harness runs migrations in its own new database and uses a
temporary Kafka topic. It changes a test throttle counter and intercepts
one response after forwarding the request to Express. It supplies no
synthetic success response or client balance. The root Vitest suite runs
the existing backend tests under tests/. The frontend package owns jsdom.

## Corrections and coverage limits

The first development-server navigation timed out. A subsequent test build
mixed development JSX with production React and rendered a blank screen.
The harness now compiles an isolated production bundle with matching
runtimes. Other corrections included lint globals for browser callbacks,
field-by-field pending payment matching after reload, stale review checks
and more space for the mobile payment action. Reviewed sign-in and wallet
screens at 1440 × 900 and 390 × 844. Checked labels, keyboard focus,
reduced motion styling, local token handling and recovery paths.

Playwright used headless Chrome on Windows with desktop and mobile viewport
sizes. Physical phones, other browser engines, assistive technology and
production TLS deployment remain unverified. Vite stripped two misplaced
annotation comments in Zod. Backend Vitest emitted a Vite CJS warning.
Neither warning failed the run. Earlier milestone results follow for context.

# M5 verification

**105 tests passed across 15 files, with zero failures or skips.** The M4
baseline at 071af40 passed 93/93 across 12 files in 55.00 seconds. The
existing authentication cases now exercise the cookie-only contract. The
transfer fixtures create real sessions. No authentication bypass was added.

| Command or check | Result |
| --- | --- |
| `docker compose ps` | PostgreSQL 16 and Apache Kafka 4.3.0 healthy |
| `npm run db:migrate` | Applied V014 and V015 on top of the 13 existing versions |
| `npm run db:migrate:status` | 15 applied and zero pending |
| `npm run build` | Strict TypeScript build passed |
| `npm run lint` | ESLint passed for src |
| `npm test` | 105/105 passed in 110.61 seconds |
| `node dist/cli/migrate.js up` | Repeat found no work with API keys deliberately invalid in the child process |
| `node dist/cli/events.js status` | No pending events, published events missing receipts or dead letters. The HTTP app refused the same invalid keys |
| OpenAPI checks | Parsed YAML, resolved all 174 internal references and matched 16 method/path pairs against compiled Express routes |
| Read-only development checks | Zero reconciliation issues, leftover test databases or temporary probe roles |
| `git diff --check` | Passed. Git emitted Windows line-ending notices |

### Focused checks

- `npm test -- tests/auth-wallet.test.ts tests/transfers.test.ts tests/concurrency.test.ts`
  passed 40/40. Password replacement, expired JWTs, wallet isolation, paired
  postings, competing spends, opposite directions and duplicate payments passed.
- `npm test -- tests/security.test.ts` passed 5/5. Simultaneous refresh
  produced one success and one 401. Replay revoked both the old access token
  and its successor while a second login remained usable. Tests exercised
  owner-only revocation, absolute expiry, logout, all-session password reset,
  origin checks, preflight, custom header enforcement, cookie flags, body
  limits, concurrent throttling in all four scopes and delayed payment retry.
- `npm test -- tests/fraud.test.ts tests/payment-probe.test.ts tests/payment-upgrade.test.ts`
  passed 16/16. Under both frequency and velocity limits two of six payments
  completed, four were rejected and two events were recorded. Replays retained
  outcomes under changed thresholds. A forced posting failure rolled back the
  audit. Large amount and repeated failure rules also passed.
- `npm test -- tests/roles-demo.test.ts` passed 2/2. PostgreSQL accepted
  scoped writes and denied destructive DDL, TRUNCATE, ledger mutation,
  direct opening funding by the API role and worker credential or balance
  reads. The CLI refused production, absent opt-in, fractional paise and
  duplicate funding. A 500-paise opening remained intact and reconciled.
- The full run included all seven M4 Kafka tests using real Kafka and
  PostgreSQL. This run used the normal isolated outage socket and live
  recovery path. The earlier M4 broker shutdown drill remains documented below.

### Changes and limits

Replaced the previous reusable refresh flow, client-only logout and cookie
access-token fallback. Removed wallet balances and amounts from debug logs
and reflected payment keys and balances from errors. No M5 test failures
remained. This verification used Windows, npm.cmd, Vitest 2.1.9 and local
Compose services. The existing Vite CommonJS deprecation warning remains.
The privilege test creates disposable roles in a transaction and rolls back.
No deployment logins were created. HTTP tests use Supertest. Browser UI,
live production TLS and external security assessment remain untested.

# M4 verification

**93 passed across 12 files, zero failures and zero skips** in the final
full run. Windows, Node 24.18.0, Vitest 2.1.9, Compose PostgreSQL 16 and
Apache Kafka 4.3.0 in KRaft mode. Commands used npm.cmd on PowerShell.
The original 86 tests remain in the suite.

| Command or check | Observed result |
| --- | --- |
| M3 baseline at 8133fcf | Clean main, 11 applied migrations, build and lint passed, 86/86 tests in 45.88 s |
| `docker compose up -d --wait kafka` | New broker healthy. Existing PostgreSQL service and volume preserved |
| `npm run db:migrate` | Applied V012 and V013. Second run found no pending migrations |
| `npm run db:migrate:status` | 13 applied, zero pending |
| `npm run events:setup` | Created local payment topic. Compiled setup command also succeeded on the existing topic |
| `npm run events:status` and compiled status | No backlog or dead letters on development database |
| `npm run build` and `npm run lint` | Both passed. TypeScript and ESLint cover src |
| `npm test -- tests/payment-upgrade.test.ts tests/payment-probe.test.ts` | 11 passed, including upgrade without retroactive events and rollback with no completion |
| `npm test -- tests/kafka.test.ts` | Initial five cases failed. All five passed after the readiness fix. Sixth case included in final run |
| `PAYFLOW_BROKER_DRILL=1` with `npm test -- tests/kafka-outage.test.ts` | Live broker stopped and restarted twice. First run passed in 32.74 s. Same-producer drill passed in 30.69 s |
| `npm test` | 93/93 passed in 52.84 s including all financial concurrency, ledger and reconciliation tests |
| `git diff --check` | Passed. Windows line-ending conversion notices only |

### Failure evidence and fixes

Topic creation returned before the broker could reliably serve metadata.
The first run included UNKNOWN_TOPIC_OR_PARTITION and unconfirmed publishes.
Setup now polls for partition leaders with a deadline. The original method
references and asynchronous cleanup also failed lint. Arrow callbacks and
explicit awaited cleanup fixed these issues.

- A separate publisher process exited after an actual Kafka acknowledgement
  and before its SQL acknowledgement. The test advanced the lease deadline
  in its isolated database, rejected a stale owner, and verified the same
  partition's next offset produced only a duplicate outcome.
- A simulated offset failure after durable notification insertion forced a
  fresh consumer to see the original offset. The receiving user saw one
  notification. Unauthenticated, sending and unrelated users were denied.
- Two publishers overlapped with six distinct events. A separate SQL NOWAIT
  probe acquired each row during publication. All six were delivered. The
  ledger and wallet checks agreed.
- Malformed JSON, an unsupported schema and an altered amount went to
  quarantine. A temporarily unavailable quarantine table prevented offset
  advancement. Failure metadata omitted the injected private field.
- A PostgreSQL trigger counted three failed inserts before quarantine.
  Two controlled replays yielded one receipt. A separate one-time failure
  succeeded on attempt two. Five concurrent inserts for one event yielded
  one creation and four duplicate outcomes.
- Normal runs use a disconnected bootstrap socket followed by live Kafka.
  The separate live drill stopped only the new Kafka container, observed a
  committed transfer and one unpublished row, restarted Kafka and consumed
  that event. The second drill reused the producer across the outage.

The test role needs CREATEDB and topic administration on the local broker.
The live drill is operator-controlled. See [recovery](LEARNING_NOTES.md#18-recovery-and-replay).
This single-replica setup does not test multi-broker failover or permanent
disk loss. Vitest still emits its Vite CommonJS deprecation warning.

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


## M7 · 31 December 2026

npm test passed 111/111 across 18 files in 219.49 s with PostgreSQL 16
and Kafka. tests/operations-money.test.ts covers duplicate submissions,
late signed delivery, invalid signatures and timestamps, changed terms,
concurrent partial returns, durable declines, reversals, cross-account
denials, SQL protection, zero discrepancies and conserved openings.
tests/payment-upgrade.test.ts compares ordered ledger rows across V015
and V016. Backend build and lint passed. Frontend build, 12/12 tests and
existing Chrome flows passed with one pair, one notification, zero issues
and 1,000,050,000 total paise. New screens are scheduled for the UI phase.


## M8 · 31 December 2026

Backend 114/114 in 218.85 s across 19 files. Both builds and lint passed.
Frontend 12/12 on a separate run in 8.54 s. A simultaneous run with
Chrome and backend tests exceeded the 5 s login test timeout once. No
timeout was increased. Chrome created a merchant, rendered a QR code,
paid 425 paise from another browser profile and returned 125. All three
transfers including the existing flow reconciled with six entries, three
notifications and unchanged total. tests/gateway.test.ts exercised expiry,
concurrent settlement, owner isolation, real HTTP signatures, backoff
and dead-letter handling. No external receiver was contacted.


## M9 · 31 December 2026

117/117 backend checks in 402.64 s, 12/12 frontend checks and the
extended Chrome suite passed. Builds and lint passed. The first Redis
test cleanup retained a pool after resetting modules. Switching endpoints
without replacing modules fixed cleanup. The isolated database was removed.
The real V015 drill upgraded to V018 with 104 original transactions,
208 entries and 17,000 original paise plus the 1,000,000,000 opening.
The restricted worker reported 1,000,017,000 for both totals and zero issues.
M8 CI stopped at npm audit. Updating transitive js-yaml 4.3.2 to 4.3.3
cleared both registry audits. The local images were built before that
development dependency update.

ops/cache-probe.cjs compared 100 sequential review_health statements with
100 warm reads on unchanged local data inside the review role. PostgreSQL
p50/p95/p99 were 3.23/11.14/11.93 ms, Redis 1.98/12.59/18.09 ms. One
initial miss, 100 hits and no fallbacks. All payloads matched. The median
improved and 100 SQL summaries were avoided. Tail latency increased.
This excludes HTTP and does not establish end-to-end capacity.


## M10 · 31 December 2026

The [lab journal](ops/RELIABILITY.md) records both nine-scenario runs
and all four k6 legs. The optimized run used 4,000 cumulative transfers.
The driver restarted the stalled notification process after publication.
The restricted API report matched the file. Chrome verified desktop and
mobile width. Four Prometheus targets, three workers and all ten Grafana
queries passed. Docker images built. 50/50 targeted backend tests passed
after correcting a webhook fixture that assumed queue order. The receiver
now acknowledges a specific sale on its second attempt regardless of ties.
M9 hosted verification passed at 63f46a6.


## React workspaces and portfolio

Backend 118/118 across 21 files with PostgreSQL, Kafka and Redis. Frontend
15/15 across two files. Both builds and linters passed. Playwright in
Chrome exercised sign-in via a checkout link, merchant onboarding, two
orders, QR rendering, one sale, partial refund, timeline, signed duplicate
funding with a lost HTTP response and reload, and a restricted investigation.
Final browser SQL showed 4 transfers, 8 entries, 4 notifications,
1,000,050,000 paise, zero dead letters and zero issues. Separate private
HTTPS inspection matched the operator API to the measured JSON, verified
desktop and mobile widths, all four scrape targets and all ten dashboard
queries. The retained database restore matched 18 migrations and the
4,000-payment run reported in ops/RELIABILITY.md. M10 GitHub Actions
run 52999383390 passed. The README includes selected browser captures.


## Release engineering audit

GitHub run 53001304162 on a4d4b35 failed the Chromium sign-in detour
despite a local pass. Moved checkout restoration to the authenticated
router. A local suite running across a webhook edit observed HTTP 500
instead of 409 on the losing delivery. The targeted rerun passed 11/11.
A fresh full run of the completed source passed 120/120 across 22 files
in 312.58 s against PostgreSQL, Kafka and Redis. Both builds and lints
passed. Frontend tests passed 16/16. Chrome completed all flows including
the sign-in detour and reconciled four pairs, four receipts and
1,000,050,000 paise with zero issues. Parsed OpenAPI with 30 distinct
operation IDs and 228 internal references, all resolved. Only V016, V017
and V018 were added relative to 56e4a183.


## Hosted checkout sign-in regression

GitHub run 53002880653 still timed out looking for the merchant after
the registration detour. The logs did not isolate which intermediate step
failed. Changed the sign-in link to target the validated checkout URL and
synchronized Playwright with each mounted form. Frontend lint and real
Chrome passed with HTTP 200 for both login and checkout preview, QR
rendering, sale, return, lost top-up response, retry, reconciliation and
conservation. All four transfers produced paired postings and notifications.


## Five-minute k6 workloads and recovery evidence

The marked local lab passed 9/9 scenarios a third time. The driver
observed 260 HTTP attempts, 50 committed payments and 100 entries before
the two sustained legs. With 8 VUs across 4 independent wallet pairs,
PostgreSQL admission recorded 8,804 paid in five minutes and Redis admission
9,902 in five minutes. No k6 infrastructure errors, business declines or
throttles. See ops/RELIABILITY.md for latency and resource distributions.

Restoring into a separate database matched 18 migrations, 22,756 payments,
45,512 ledger rows, the ordered fingerprint, 22,756 outbox rows, 22,756
receipts, no notification dead letters and no issues. A scheduled run
recorded 1,001,632,300 paise in both openings and balances. The deployed
API login lacked SELECT on signing_key and the worker login retained it.
HTTPS Playwright compared the lab JSON with the restricted API and tested
both viewport widths. All ten dashboard queries and four Prometheus targets
were verified. Both local Compose projects were stopped with volumes retained.

GitHub Actions [53004108628](https://github.com/Himalaya-cmd/PayFlow/actions/runs/53004108628)
passed d1449e7 including Chromium checkout, both package checks, the
disposable release network, HTTPS, recovery and backup restore.
