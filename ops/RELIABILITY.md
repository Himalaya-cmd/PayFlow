# Payment Reliability Lab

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