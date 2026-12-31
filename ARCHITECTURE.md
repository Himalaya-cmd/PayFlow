# PayFlow extension plan

## Starting point

Local and remote main matched 56e4a183. The working tree also had an
unstaged frontend start script. V008 checks transfer pairs, V009 links
terminal decisions, V010 records openings, V011 reconciles them, V012
enqueues completions and V015 records risk. Existing history is immutable.
Use new forward migrations, stop writers during upgrade and keep pg, the
React package and the separate worker processes.

## M7 conservation contract

Create exactly one non-login INR treasury at migration with 1,000,000,000
paise of fictional opening inventory recorded by V010. No replenishment
API. Ordinary registration issues zero. Outside isolated test openings,
the sum of INR balances including treasury must equal known openings.
Unknown historical openings remain discrepancies. A top-up moves inventory
to the owner only after verified provider success. Failure or timeout moves
zero. A timeout stays pending for later verified delivery. Refuse overdraft,
overflow and mismatched currency. Never expose a treasury credential.

Use separate immutable request terms and terminal results. Serialize on the
intent or original transaction before acquiring both wallet locks in UUID
order. Admit internal postings and write ledger, decision, outbox and
business result on the same client. Keep ordinary transfer admission and
its existing crash recovery. Only recipients can return funds to the original
source. Refunds may be partial. A reversal must undo the entire untouched
payment. Exclude returns of returns. Serialize the aggregate cap in SQL.
Count failed attempts separately and never retry a committed failure as new.
Verify timestamp and raw bytes before deduplication. A unique event ID and
a terminal intent guard cover both transport retries and new IDs.

## Subsequent boundaries

- M8 binds one merchant identity to a dedicated wallet, reserves order references
  per merchant, and serializes authenticated checkout on the order. Only the
  database result confirms payment. Deliver signed notifications asynchronously
  to configured simulator destinations with leases, bounded backoff and quarantine.
- M9 checks roles on the server. Use restricted views and grants for operators.
  Redis owns transient buckets and non-financial cache entries. Degrade safely
  to PostgreSQL controls. Scheduled checks report discrepancies without edits.
- M10 extends the marked Compose rehearsal. Keep Docker access in the local
  driver. Expose measured results only. Compare workloads with conserved funds,
  reconciliation, request outcomes, queue recovery and host limitations.
- Keep the browser session coordinator. Persist uncertain commands with stable
  keys per account. Show receipts from the API. Never put credentials in links.
