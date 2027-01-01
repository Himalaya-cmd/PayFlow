# Payment Reliability Lab

## Release checks · 1 January 2027

Run `npm test -- tests/independent.test.ts tests/kafka.test.ts --reporter=verbose`
with the development dependencies running. The two-file run passed 8 tests.
[The burst](../tests/independent.test.ts) opened 100 separate senders with
500 paise each and 100 empty recipients in a disposable PostgreSQL database.
One Promise.all submitted 100 different keys and amounts 1–100 paise through
Supertest against Express. All 100 returned 201. SQL matched every wallet,
key, amount, debit, credit and outbox row. The 5,050 paise moved produced
200 entries. Total inventory including treasury stayed at 1,000,050,000
paise and reconcile_now returned zero.

On the Windows host described below, time from batch start to each response
was 3,264.84 / 3,897.71 / 3,910.78 ms at p50 / p95 / p99. Last completion
was 3,928.57 ms. Setup was excluded. The frontend tests overlapped part of
the two-file run. This measures a burst through the HTTP handler and shared
pool, without nginx, TLS or 100 simultaneous database connections. An earlier
overloaded suite during image scanning saw only 73 of 100 responses reach
201. The other outcomes were not classified. Do not infer capacity from
either run. Existing same-key and contested-balance probes remain separate.

### Broker recovery

The historical runs below include interventions. A diagnostic with a raw
Kafka iterator reproduced a failed fetch followed by heartbeats without
delivery of an acknowledged record. This isolates a failure mode but does
not establish the exact cause of every earlier stall. The [consumer](../src/modules/notifications/consumer.ts)
now handles explicit heartbeat stalls and lost membership. An idle probe
checks for published events missing a receipt for over 20 seconds, excluding
canonical exhausted deliveries. Quiet queues alone do not cause restarts.
After the in-flight handler completes, the supervisor rejoins the same group
from committed offsets. A failed offset commit can repeat delivery. Receipt
uniqueness makes this safe. Order is per partition, with no global order.

The [Kafka test](../tests/kafka.test.ts) injects a stall during offset 0 and
checks that the next subscription reads offset 1 as a duplicate with one
durable receipt. Both disposable outage drivers require recovery with the
original worker and have no manual restart fallback. A persistently missing
record beyond broker retention requires investigation and controlled replay.

## How to read the measurements

The [runbook](RUNBOOK.md#payment-reliability-lab) starts only the marked
Docker Compose project. Neither React nor Express has access to Docker.
The Node driver checks the local socket, cluster, fixture identities and
disposable markers. It waits for notifications before and after each
scenario, then compares fresh PostgreSQL snapshots. A run that misses the
expected response mix, has a nonzero issue count, changes total paise,
leaves an unresolved request or lacks a pair, outbox event or notification
fails the check. Only completed checks enter the local JSON file.

[reliability.mjs](reliability.mjs) times concurrent HTTPS requests with a
new connection per request. Latency is nearest rank, including declines.
The lost-response probe discards the body after headers arrive and verifies
the commit before retry. Duplicate provider delivery uses one HTTP top-up
and two internally signed deliveries. The refund row includes the original
purchase. A backlog sample is not a peak. Retries count additional relay
claims. Business denials and throttles do not count as infrastructure errors.

[traffic.js](traffic.js) uses k6 inside the Docker network without TLS.
Eight virtual users share four disjoint payer and recipient pairs. Each
iteration transfers five paise under a fresh key then sleeps 80 ms.
Each measured leg runs 30 seconds. A five-minute mode is also available.
Report k6 request duration and iteration throughput separately from
recovery time. Docker stats samples CPU and memory during each leg.
Independent pairs remove a single recipient hot spot. Each payer still
serializes concurrent debits. Only the lab raises policy limits for the burst.

## First run, 31 December 2026

Windows, Intel Core i5-8365U, eight logical threads, 16,985,317,376 bytes
of host memory. Docker Desktop reported eight CPUs and 8,228,818,944 bytes.
The retained cluster began with 104 payments. One API, PostgreSQL 16,
Kafka 4.3, Redis 7 and single workers. The first backend image used the
original M9 transfer path. Development checks overlapped parts of the run.

| HTTPS scenario | Requests and outcome | New payments | Entries | p50 / p95 / p99 ms |
|---|---|---:|---:|---|
| Same key | 100 accepted | 1 | 2 | 5132 / 5752 / 5813 |
| Competing debits | 1 accepted, 99 denied | 1 | 2 | 4066 / 5349 / 5423 |
| Independent pairs | 40 accepted | 40 | 80 | 1096 / 1760 / 1794 |
| Lost response | 1 discarded, 1 accepted | 1 | 2 | 38 / 133 / 133 |
| Kafka offline | 1 accepted | 1 | 2 | 58 / 58 / 58 |
| Duplicate event | 1 accepted | 1 | 2 | 303 / 303 / 303 |
| Refund race | 3 accepted, 10 denied | 3 | 6 | 710 / 858 / 858 |
| Redis interrupted | 2 accepted | 1 | 2 | 339 / 453 / 453 |
| Relay killed | 1 accepted | 1 | 2 | 147 / 147 / 147 |

The broker outage and worker termination each exposed a backlog of one.
Four additional publish attempts were observed in the broker scenario.
Every final queue had zero pending events and zero discrepancies.

| k6 admission | Requests | Requests/s | p50 ms | p95 ms | p99 ms | Infrastructure errors |
|---|---:|---:|---:|---:|---:|---:|
| PostgreSQL fallback | 615 | 20.40 | 281.96 | 616.92 | 800.07 | 0 |
| Redis bucket | 1114 | 36.98 | 121.96 | 263.37 | 359.08 | 0 |

All requests paid. No business denials or throttling in these two legs.
Example samples from the first leg showed PostgreSQL using 215% of one CPU
and 77.5 MiB, with the API at 106% and 46.76 MiB at the same sample.
The Redis leg included a sample with PostgreSQL at 201% and 79.56 MiB,
API at 60% and 68.11 MiB, and Redis at 2.21% and 4.305 MiB. This was
a sequential comparison with warm-up, other processes and growing history.
It cannot isolate the effect of Redis or predict production capacity.

## Change under test

The admission query always reread fresh inserts. Even completed retries
locked both mutable wallets. A PostgreSQL RETURNING clause removes the
extra read for the insert winner. A matched terminal receipt can be returned
from V009 and the immutable V008 debit in one snapshot. Pending requests
still lock, inspect the decision again and follow the full posting path.
See tests/concurrency.test.ts for the held-lock experiment.


## Second run with optimized admission

The same fixture driver and host repeated all nine checks. The retained
history was larger and background activity differed. HTTP outcomes and
posting counts matched the first run. One hundred identical submissions
returned one receipt with p50/p95/p99 of 1634/2034/2162 ms. Competing
debits measured 3615/4372/4429 ms. Independent pairs measured 975/1361/1408 ms.
These observations include TLS, connection churn and host load. The held-lock
test provides direct evidence for the reduced lock dependency.

| k6 admission | Requests | Requests/s | p50 ms | p95 ms | p99 ms | Infrastructure errors |
|---|---:|---:|---:|---:|---:|---:|
| PostgreSQL fallback | 891 | 29.58 | 150.25 | 434.17 | 599.42 | 0 |
| Redis bucket | 1176 | 38.93 | 110.29 | 239.56 | 304.48 | 0 |

The fallback leg sampled API 108% CPU and 45.71 MiB, PostgreSQL 128%
and 92.85 MiB at 6.4 s. The other leg sampled API 76% and 70.61 MiB,
PostgreSQL 160% and 82.8 MiB and Redis 5.35% and 4.57 MiB at 6.3 s.
All 2,067 k6 requests paid. The broker scenario again needed four retry
claims. Publication recovered first. The receipt was still absent at the
45-second guard, so the local driver restarted the notifications process
and checked durable progress again. Worker termination separately exercised
a killed outbox process. Both queues drained. Final cumulative counts were
4,000 payments, 8,000 entries, 4,000 receipts, zero unpaid publications,
zero dead letters, zero discrepancies and 1,000,827,200 total paise.

## Third run with sustained traffic

On the same host on 31 December 2026, the audited backend repeated all nine
scenarios against 4,000 existing payments. The [operator capture](../docs/reliability.png)
shows per-scenario requests, outcomes, latency, entries, queue samples,
publish retries and discrepancies. There were 260 HTTP attempts including
the lost response and 50 new payments. Each scenario drained to zero and
reconciled. The broker drill measured 116.11 ms for the payment and about
128 seconds for the outage sequence through initiating consumer recovery.
The relay claimed five additional attempts. The driver restarted the
consumer after 45 seconds without a receipt and checked for durable
delivery before proceeding. Scenario elapsed time excludes the final drain.

With SOAK=1, four fresh pairs served eight virtual users for five minutes
per mode. The same actors performed both legs. The intervals include
the configured 80 ms iteration delay in throughput. HTTP durations exclude
that delay. All 18,706 k6 requests paid. No throttles, business rejections,
infrastructure errors or additional publication claims occurred in either leg.

| Admission | Paid | Entries | Requests/s | p50 ms | p95 ms | p99 ms | Max ms |
|---|---:|---:|---:|---:|---:|---:|---:|
| PostgreSQL fallback | 8,804 | 17,608 | 29.33 | 145.51 | 471.28 | 642.19 | 1,119.24 |
| Redis bucket | 9,902 | 19,804 | 32.99 | 142.56 | 305.10 | 416.71 | 688.46 |

Docker CPU is a percentage of one logical CPU. CPU percentiles use
nearest rank. Memory is the highest sampled value. Sampling can miss
short spikes. The samples came from the driver on the same host.

| Leg | Container | Samples | Median CPU | p95 CPU | Highest MiB |
|---|---|---:|---:|---:|---:|
| Fallback | API | 49 | 62.08% | 143.02% | 120.7 |
| Fallback | PostgreSQL | 49 | 141.78% | 175.48% | 111 |
| Redis | API | 48 | 74.69% | 147.94% | 153.7 |
| Redis | PostgreSQL | 48 | 169.26% | 219.15% | 137 |
| Redis | Redis | 48 | 3.62% | 8.20% | 5.312 |

Local browser verification and development services overlapped parts of the
fallback leg. Redis ran second with a larger transaction history. The median
latencies were close, while tail latency differed more. Both modes continued
to spend most sampled CPU in PostgreSQL. Use alternating runs with controlled
host load and query-level profiling before attributing the difference to Redis.

The separate restore matched all 18 migrations, the ordered ledger fingerprint,
22,756 transactions, 45,512 entries, 22,756 outbox rows and 22,756 receipts.
The final INR sum and opening sum were both 1,001,632,300 paise. The driver
added 805,100 paise of recorded fixture openings before workloads. No pending
publications, missing receipts, dead letters or reconciliation issues remained.
