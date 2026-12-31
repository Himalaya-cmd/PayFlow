# Release engineering review

Scope is the change from 56e4a183 through the M7–M10 simulator and browser
workspaces. This is an internal engineering review. It covers the source,
runtime grants, migration path, browser tests and a single-machine rehearsal.
It does not certify a payment service or authorize public access.

## Findings and fixes

| Finding | Change | Regression evidence |
|---|---|---|
| Whole-table merchant grants let the API role read or choose a signing key. | ops/grants.sql revokes the previous grant and lists permitted columns. Existing operators must reapply the file. | tests/roles-demo.test.ts simulates the earlier grant, performs ordinary writes, denies API reads and inserts of the key and checks worker access. |
| An event ID collision across different intents could surface as a SQL error after both deliveries passed their initial lookup. | src/modules/operations/service.ts checks the insert count. A conflict raises a business exception inside the transaction, rolling back every provisional posting. | tests/operations-money.test.ts races the same ID across two intents and checks balances and the event count. |
| A one-shot reconciliation command could signal success on a database error or discrepancy. | src/cli/reconcile.ts returns distinct exit codes. Scheduled runs continue to report failures. | tests/reconcile-worker.test.ts checks a clean database, an injected mismatch and an absent database. |
| The rehearsal passed a plaintext fixture password in a SQL statement. | ops/drill.mjs hashes it in memory before fixture creation. | The driver authenticates each fixture against Express before measuring. |
| An interrupted run could leave an older successful report on screen. | ops/reliability.mjs writes an initial partial report after the environment guard. Only complete runs receive a finish timestamp. | ops/lab-browser.mjs compares the completed report with the operator response. |
| A paid QR could remain visible and a login detour could lose the checkout destination. | frontend/src/Merchant.tsx shows links only for open orders. The authenticated router in main.tsx restores checkout using checkoutDestination in model.ts. | frontend/e2e/flows.mjs goes through account creation navigation, sign-in, payment, return and a second order. |

## Invariant review

- **Upgrade and issuance** — Only V016–V018 were added. Compare the V015
  ledger before and after in tests/payment-upgrade.test.ts. A one-time
  opening for the non-login treasury is explicit. Existing unverified
  openings remain visible. tests/reconciliation.test.ts checks equal and
  opposite drift, which a currency sum alone would miss.
- **Commit boundary** — Follow settle in src/modules/transfers/services/transfer.service.ts.
  The same client holds ordered wallet locks through paired ledger entries
  and the terminal decision. V016 and V017 link compensations and checkout
  attempts within that transaction. The completed replay reads an immutable
  snapshot. tests/concurrency.test.ts checks this while a wallet is locked.
- **Authoritative amounts** — The payer supplies only a key to confirm an
  order. tests/gateway.test.ts checks competing payers, expiry, amount
  tampering, separate business balances, owner-only refunds and signed
  HTTP delivery. The checkout constraint rechecks expiry at posting.
- **Administrative boundary** — src/modules/operator/routes.ts checks
  membership again after switching roles. V018 restricts replay to canonical
  records and writes the actor and target atomically. tests/operator.test.ts
  checks concurrent replay and revocation. The application supplies the
  authenticated actor ID. Database owners and the API process remain trusted.
- **Recovery** — tests/redis.test.ts exercises independent clients, loss of
  Redis and a spoofed proxy header. PostgreSQL decides whether a submitted
  key paid. The real [lab runs](ops/RELIABILITY.md) verify the queue drains
  and compare ledger, outbox and notification counts. The restore drill also
  compares an ordered ledger fingerprint against a separate restored database.

## Residual risks and operating limits

1. The API has balance-update permissions for the existing posting path.
   Protect its credentials and restrict database connections. Direct owner
   changes can create drift. Alerts and reconciliation detect discrepancies
   and never adjust balances. Persisted detail is limited to 100 samples.
2. The treasury is finite and serialized. A timeout can stay pending until
   authenticated simulator delivery. A success from the provider can still
   fail to post if inventory is exhausted. Read the payment receipt.
3. The broker recovery drill sometimes needs a notification consumer restart.
   Monitor published events missing receipts as well as the outbox. Delivery
   is at least once. A receiver must persist event IDs. Provision signing
   keys privately and run the optional delivery worker for the fixed sink.
4. Redis fallback can allow a transition burst. Cached queue data can lag
   by three seconds. Even an empty cache cannot authorize an operation.
5. The Compose installation shares one host and a worker database group.
   Before public access, isolate worker credentials, establish key rotation,
   add off-host backup and alert destinations, and perform an independent
   security review. Keep the disposable driver and its data entirely separate.
   No real financial integration or production capacity claim is included.

See [test results](TEST_RESULTS.md), the [runbook](ops/RUNBOOK.md) and
[API recovery rules](API.md#recovery-rules) for reproduction.
