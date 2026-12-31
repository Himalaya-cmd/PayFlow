# PayFlow

[![PayFlow verification](https://github.com/Himalaya-cmd/PayFlow/actions/workflows/verify.yml/badge.svg?branch=main)](https://github.com/Himalaya-cmd/PayFlow/actions/workflows/verify.yml)

**An INR wallet, merchant checkout and failure-recovery lab for learning payments engineering.**

Send a payment, discard the response after commit, retry the same request and
inspect the two ledger entries. Stop Kafka and watch settlement continue while
notifications wait. Compare a customer's receipt with the merchant's revenue,
the fraud decision and the operator's reconciliation report.

Everything is simulated. There are no bank accounts, card details or external
payment networks. Keep the demo private. All accounts shown here are fictional.

![Wallet dashboard with simulated funds](docs/wallet.png)

| Merchant settlement and QR checkout | Operator reliability results |
|---|---|
| ![Merchant workspace](docs/merchant.png) | ![Reliability Lab](docs/reliability.png) |

See the [mobile checkout](docs/checkout.png). All screenshots come from
browser tests against disposable accounts. The pictured QR code belongs
to an inactive local test order.

## Try it locally

Use Node 24.6 or later on the 24.x line, npm, Docker Compose v2.24+ and
Chrome. Use loopback on a trusted development machine. Keep the root
.env out of version control. The React build reads only public settings.

1. Install both packages with `npm ci` and `npm --prefix frontend ci`.
2. For a new checkout copy .env.example to .env. Generate independent
   values for DB_PASSWORD, JWT_ACCESS_SECRET and JWT_REFRESH_SECRET.
   Use a password manager or run `openssl rand -hex 32` separately for
   each. Keep existing installation credentials intact. For the local API
   set REDIS_URL to redis://127.0.0.1:6384. Leave TRUSTED_PROXY_IP unset.
3. On an upgrade stop writers and back up first. Start dependencies and
   prepare the topic and schema.

~~~sh
docker compose up -d --wait postgres kafka redis
npm run db:migrate
npm run db:migrate:status
npm run events:setup
~~~

Run these processes in separate terminals. The merchant HTTP delivery
worker is optional and requires a private simulator receiver.

~~~sh
npm run dev
npm run worker:outbox
npm run worker:notifications
npm run worker:reconcile
npm --prefix frontend run dev
~~~

In the project root, see [the OpenAPI file](openapi.yaml) for all 30 documented
operations. The internal readiness probe is separate. Open [localhost:5173](http://localhost:5173). Use separate browser profiles
for distinct accounts. A new wallet starts at zero. For private HTTPS,
database roles, monitoring and the marked lab see the [runbook](ops/RUNBOOK.md).
The development database login is administrative. Never expose it or use
it as the runtime login for a deployment.

## Demonstration walkthrough

1. Register **Anika Rao** as anika@example.test and **Kabir Shah** as
   kabir@example.test in separate profiles. Choose unique local passwords.
2. In Anika's wallet add ₹500 with duplicate delivery. Check for one
   receipt. Try a timeout to see pending funding without a credit.
3. Open Kabir's merchant workspace, onboard **Mango Press** and create
   order BOOK-204 for ₹125. Share its URL or scan its locally rendered QR
   code from a device that can reach the same private origin. A phone's
   localhost refers to the phone. Use the link in the second profile
   for a loopback-only rehearsal.
4. Review the amount and merchant as Anika. Confirm once. Inspect the
   transaction ID and compare it with the merchant order. Refund ₹25 and
   check the ₹100 net sale. A reversal applies only to an untouched payment.
5. For operator review, use the dedicated grants in the runbook. Have
   an administrator provision a separate reviewer such as **Meera Iyer**.
   Search by transaction ID. Check policy, publication, notification and
   reconciliation. There is no public operator sign-up.
6. On the separate marked fixture cluster, follow the [lab instructions](ops/RUNBOOK.md#payment-reliability-lab).
   Use `node ops/drill.mjs lab` for measured scenarios and
   `node ops/drill.mjs inspect` to compare the JSON report with the
   authenticated operator API and browser. Never point the driver at
   the installation used for personal accounts.

## Architecture

~~~mermaid
flowchart LR
  React[React and TypeScript] --> Edge[Private Nginx TLS]
  Edge --> API[Express modular monolith]
  API --> PG[(PostgreSQL)]
  API --> Redis[(Redis)]
  API --> Sim[Signed simulator]
  Sim --> API
  PG --> Relay[Leased outbox relay]
  Relay --> K[Kafka]
  K --> Inbox[Notification consumer]
  Inbox --> PG
  PG --> Hooks[Merchant delivery worker]
  Hooks --> Sink[Private simulator receiver]
  Check[Scheduled reconciliation] --> PG
  Prom[Prometheus] --> API
  Prom --> Relay
  Prom --> Inbox
  Prom --> Check
  Grafana --> Prom
  Lab[Local CLI only] --> Edge
  Lab --> Report[Read-only report]
  Report --> API
~~~

| Choice | Benefit | Cost |
|---|---|---|
| One TypeScript codebase and direct pg | Explicit SQL, transaction scope and lock order | More handwritten mappings and SQL tests |
| PostgreSQL row locks and immutable receipts | Can recover an unknown commit without a second debit | A popular wallet serializes spending |
| Finite treasury | All new money has a recorded origin | Top-ups contend on one reserve and can run out |
| Outbox and Kafka | Settlement survives broker failure | Eventual visibility, leases, duplicates and retention |
| Redis buckets and queue cache | Avoid hot counter writes and repeated summaries | Short-lived stale counts and transition bursts |
| Separate worker processes | Independent restart and restricted grants | More services to observe on one host |

## Database relationships

~~~mermaid
erDiagram
  USERS ||--|| WALLETS : owns
  USERS ||--o{ AUTH_SESSIONS : opens
  WALLETS ||--|| WALLET_OPENINGS : starts
  WALLETS ||--o{ PAYMENT_REQUESTS : submits
  PAYMENT_REQUESTS ||--o| FRAUD_DECISIONS : evaluated
  PAYMENT_REQUESTS ||--o| TRANSACTIONS : completes
  TRANSACTIONS ||--|{ LEDGER_ENTRIES : posts
  WALLETS ||--o{ LEDGER_ENTRIES : records
  TRANSACTIONS ||--o{ PAYMENT_RETURNS : original
  TRANSACTIONS o|--o| PAYMENT_RETURNS : compensation
  PAYMENT_REQUESTS ||--o| PAYMENT_OUTBOX : enqueues
  PAYMENT_OUTBOX ||--o| NOTIFICATIONS : delivers
  WALLETS ||--o| TREASURY : reserve
  WALLETS ||--o{ FUNDING_INTENTS : receives
  FUNDING_INTENTS ||--o| FUNDING_EVENTS : resolves
  USERS ||--o| MERCHANTS : manages
  MERCHANTS ||--|| WALLETS : settles
  MERCHANTS ||--o{ MERCHANT_ORDERS : creates
  MERCHANT_ORDERS ||--o{ CHECKOUT_ATTEMPTS : attempts
  MERCHANT_ORDERS ||--o{ MERCHANT_DELIVERIES : publishes
  USERS ||--o| OPERATORS : authorized
  USERS ||--o{ OPERATOR_AUDIT : acts
~~~

### Payment and replay

~~~mermaid
sequenceDiagram
  participant C as Customer
  participant A as API
  participant P as PostgreSQL
  participant W as Relay
  participant K as Kafka
  participant N as Notification consumer
  C->>A: Send terms with a stable key
  A->>P: Admit unique request for this wallet
  alt Matching completed request
    P-->>A: Original immutable debit snapshot
  else New or pending
    A->>P: Begin and lock wallets in UUID order
    A->>P: Recheck decision and evaluate policy
    alt Accepted
      A->>P: Balances, debit, credit, decision and outbox
    else Business decline
      A->>P: Durable failed decision only
    end
    A->>P: Commit with deferred integrity checks
  end
  A-->>C: Receipt or saved decline
  W->>P: Claim committed events with leases
  W->>K: Publish stable event identity
  K-->>N: Deliver event
  N->>P: Verify and insert receipt once
~~~

A key belongs to the sending wallet. Changed terms conflict. A network
timeout, throttle or unknown commit requires the original key and terms.
A durable business rejection consumes the key. Completed retries read the
historical debit balance. Notification delivery can repeat after a crash
between a broker acknowledgement and the publisher's SQL update. The
consumer checks the canonical outbox row and commits the Kafka offset
only after persisting a receipt or dead letter.

### Refund or reversal

~~~mermaid
sequenceDiagram
  participant M as Recipient or merchant owner
  participant A as API
  participant P as PostgreSQL
  M->>A: Original payment, return key and terms
  A->>P: Lock authorized original transaction
  alt Existing request
    P-->>A: Saved decision or terms conflict
  else New request
    A->>P: Read committed returns and remaining amount
    A->>P: Lock both wallets in UUID order
    A->>P: Check available funds and policy
    A->>P: Post opposite pair or record rejection
    A->>P: Validate aggregate cap, link and enqueue
    A->>P: Commit
  end
  A-->>M: Return decision and receipt
~~~

A refund may be partial. A reversal returns the full untouched amount.
Neither edits the original ledger. The V016 treasury starts with
1,000,000,000 simulated paise. A top-up debits that opening inventory.
Reconciliation compares every balance with its opening plus credits minus
debits, verifies pairs and finds mismatched payment decisions. Unknown
historical openings stay visible. Every amount is an integer count of paise.

## Reliability evidence

See [all nine failure scenarios and k6 results](ops/RELIABILITY.md), the
[historical M6 measurements](ops/MEASUREMENTS.md) and the
[verification journal](TEST_RESULTS.md).

On this Windows laptop the optimized replay run accepted 100 matching
requests, posted one transfer and had a 2.03 s p95, compared with 5.75 s
before the change. The limited-funds run accepted one of 100 competing
payments. Both checks reconciled. With eight k6 users over four independent
wallet pairs and Redis enabled, the second 30-second run recorded 1,176
payments, 38.93 requests/s, 110.29 ms median, 239.56 ms p95, 304.48 ms
p99 and zero infrastructure failures. Background load and history varied.
These measurements describe short local runs only.

During the broker outage the ledger committed ahead of delivery. The second
run required a notification worker restart after publication. Four additional
relay attempts, one observed queued event and zero final backlog were
recorded. That restore matched 4,000 transactions and 8,000 entries.

The dashboard screenshot shows a third run with five minutes per mode.
All 18,706 k6 payments settled. No requests were throttled or declined
during these two legs. The nine separate scenarios exercised contention,
business rejections and delivery failures.

| Admission | Requests/s | p50 ms | p95 ms | p99 ms | Infrastructure errors |
|---|---:|---:|---:|---:|---:|
| PostgreSQL fallback | 29.33 | 145.51 | 471.28 | 642.19 | 0 |
| Redis bucket | 32.99 | 142.56 | 305.10 | 416.71 | 0 |

Host load varied during these sequential measurements. The final restore
matched 22,756 cumulative transactions, 45,512 ledger entries and 22,756
receipts. It reported zero discrepancies and 1,001,632,300 paise,
equal to the recorded openings including the new fixtures.

## Security and operating limits

- The API validates credentials, live sessions, password versions, ownership
  and operator permissions. Access tokens stay in memory. HttpOnly refresh
  cookies rotate under browser locks. Browser writes check exact origin
  and CSRF headers. HTTPS production cookies use the host prefix.
- Payment links contain a random order ID. The API loads the merchant,
  amount, expiry and settlement state. A redirect or browser claim cannot
  complete an order. Provider signatures cover timestamp and exact bytes.
  Event and intent constraints suppress replays. Merchant callbacks use a
  separate key, a configured receiver, timeouts, leases and dead letters.
- Redis stores no authoritative money, receipts, secrets or idempotency
  decisions. The fallback limiter can admit a transition burst. Investigation
  always rechecks database permissions. Administrative replay is explicit
  and audited. A reconciliation job never repairs money.
- The local setup is a single-host teaching system. It has no real identity
  verification, regulatory approval, public perimeter, high availability,
  managed key rotation or off-host disaster recovery. Pending simulator
  timeouts require a verified event. Prepare independent controls and a
  security review before considering any public deployment.

## Verify or study

~~~sh
npm run build
npm run lint
npm test
npm --prefix frontend run lint
npm --prefix frontend test
npm --prefix frontend run build
npm --prefix frontend run e2e
~~~

The integration suites create disposable PostgreSQL databases, temporary
roles, Kafka topics and consumer groups. Use only a local development admin.
The [CI workflow](.github/workflows/verify.yml) checks both dependency
trees, the real services, Chrome flows, images, failure recovery, dashboard
queries and a database restore. The badge follows the current main branch.

Read the [API walkthrough](API.md), [OpenAPI contract](openapi.yaml), [architecture](ARCHITECTURE.md),
[decisions](DECISIONS.md), [study guide](LEARNING_NOTES.md),
[operational runbook](ops/RUNBOOK.md) and [release review](AUDIT.md).
