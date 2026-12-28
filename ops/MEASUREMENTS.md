# M6 rehearsal results

## Environment and method

Local Windows Docker Desktop, Node 24, dedicated payflow-m6-drill network,
PostgreSQL 16 Alpine, one Kafka KRaft broker and one instance of each worker.
See [drill.mjs](drill.mjs), [load.js](load.js) and [drill.yml](drill.yml).
The host was also running builds or tests during parts of this run.
Each profile used its own sender. The sender received 1,000 paise at creation.
All writes targeted one recipient. k6 called Express over the internal Docker
network with a real short-lived login. TLS, password hashing, sign-in and
Chromium rendering were outside the measured loop.

## Strict outcome run on the rebuilt stack

The following values use k6 HTTP request duration, scenario throughput
and actual status checks. This is a short smoke workload. The six virtual
users share the iteration count. Reusing a key means matching every term.

| Scenario | VUs | Requests | Requests/s | Mean ms | p95 ms | HTTP results | New transfers |
| --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| Wallet reads | 1 | 40 | 90.01 | 10.11 | 18.25 | 40 × 200 | 0 |
| Distinct keys, same pair | 6 | 12 | 6.68 | 776.27 | 1146.02 | 12 × 201 | 12 |
| Same key and terms | 6 | 12 | 50.69 | 103.98 | 166.72 | 12 × 201 | 1 |
| Competing debits of 750 paise | 6 | 6 | 18.65 | 250.32 | 302.81 | 1 × 201, 5 × 422 | 1 |
| Frequency and throttle | 1 | 24 | 17.92 | 55.23 | 101.48 | 20 × 201, 2 × 422, 2 × 429 | 20 |

All 94 checks passed. k6 thresholds enforce exact response counts. PostgreSQL
also verified the reason for each durable refusal. The policy run hit the
existing fraud cutoff of 20 successful payments, then two frequency blocks
before the isolated 22-request window returned two 429s. Throttled requests
create no admitted payment. Every accepted policy payment used 10 paise.
Existing tests also cover the amount and failure rules. Durations include
expected denials. Treat these results as local observations. A longer
soak, many independent senders, network latency and controlled host resources
are necessary to estimate capacity. No latency objective was assumed.

### Independent Ubuntu run

The [hosted run](https://github.com/Himalaya-cmd/PayFlow/actions/runs/52366504849) started with empty volumes. Its cumulative
transfer counts were 0, 12, 13, 14 and 34 across the five k6 profiles.
The recovery transfer brought the total to 35 with 70 ledger entries,
35 outbox rows, 6,000 paise and zero reconciliation issues. Replaying
after restart preserved every count.

| Profile | Requests | Requests/s | p95 ms |
| --- | ---: | ---: | ---: |
| baseline | 40 | 725.96 | 1.83 |
| parallel | 12 | 61.94 | 146.33 |
| retry | 12 | 428.01 | 21.54 |
| spend | 6 | 217.06 | 25.58 |
| policy | 24 | 186.35 | 6.76 |

Host load, hardware and resource limits differ. Both environments
enforced the same decision counts.

### Checkpoints

The isolated volumes retained 69 earlier successful fixture payments.
After each profile, the harness compared balances against the snapshot
just after funding the new fixture. Amounts are exact paise.

| Completed phase | Transfers | Ledger entries | Outbox rows | Total paise | Issues |
| --- | ---: | ---: | ---: | ---: | ---: |
| Reads | 69 | 138 | 69 | 12000 | 0 |
| Parallel | 81 | 162 | 81 | 13000 | 0 |
| Replay | 82 | 164 | 82 | 14000 | 0 |
| Competing spends | 83 | 166 | 83 | 15000 | 0 |
| Policy | 103 | 206 | 103 | 16000 | 0 |
| Database unavailable and recovered | 103 | 206 | 103 | 17000 | 0 |
| Broker offline | 104 | 208 | 104 | 17000 | 0 |
| Broker and workers recovered, payment replayed | 104 | 208 | 104 | 17000 | 0 |

All eight checks found zero negative balances and zero unresolved requests.
The extra 1,000 paise before the database drill came from a new opening.
The restarted worker pair consumed the outstanding event. All 104 receipts
were present, with zero unpublished events and zero dead letters.
The paired ledger volume was 6,580 paise for 3,290 paise transferred.

### Failures and corrections

- k6 initially warned about a misplaced maxDuration and omitted outcome
  submetrics. The script now uses the shared-iterations executor and exact
  thresholds per HTTP response. The table reports the corrected run.
- Polling during a worker restart initially observed a single ready worker.
  The verification script now waits for three healthy scrape targets, both
  workers and an empty queue, with a two-minute deadline. All ten Grafana
  panel queries returned series. The separate process tests check that
  labels exclude paths, query strings and injected references.
- During a real PostgreSQL stop the API returned HTTP 500. The subsequent
  snapshot verified the original total and zero new transfers. After restart,
  the client reissued the original terms during Kafka downtime. The API
  returned 201. An attempted publish remained outstanding until worker restart.
  The final replay returned 201 without a second posting. The browser suite
  separately interrupted the response after the database committed.
- The restore comparison originally passed before a trailing PowerShell
  carriage return caused an extra shell command. Explicit termination now
  returns zero. The final probe restored all 15 versions, balances, ledger
  fingerprint, 104 transactions, 208 entries, 104 events and 104 notifications
  with zero reconciliation issues. The archive and probe shared the same
  PostgreSQL host. No off-site restore time or loss objective was measured.
