# Proposed v1.0.0 · private simulator only

**Decision: hold public release.** No tag, public deployment, paid service or certification is implied. The candidate keeps V001–V018 and the existing modular monolith. The operational changes require new login roles on a previous installation. Keep real data out of the simulator.

## Worker upgrade

For a fresh dedicated database [init.sh](init.sh) provisions [group roles](create-roles.sql) and [separate logins](worker-logins.sql). The schema owner applies [grants.sql](grants.sql) during migration. A worker receives one password file. The Kafka setup process receives none.

| Process | Login | Intended authority |
|---|---|---|
| Outbox relay | wallet_outbox | Read and lease outbox rows and mark delivery |
| Notifications | wallet_notify | Match completions, insert receipts and quarantine, check progress |
| Merchant callbacks | wallet_merchant | Read merchant signing keys and lease callback work |
| Reconciliation | wallet_reconcile | Invoke the reconciliation function and read its health columns |

For a **dedicated existing V018** installation with wallet_worker, first take and test an encrypted backup. Stop admission, drain queues, stop the services and confirm there are no remaining worker sessions. NOLOGIN alone leaves existing sessions alive. Rehearse on an isolated copy. Provision four fresh file secrets, each at least 32 random bytes encoded as hex. Have the protected maintenance process supply OUTBOX_PASS, NOTIFY_PASS, MERCHANT_PASS and RECONCILE_PASS from the same values for this step only. Disable command echo and secret-bearing statement logging. Never put values in argv, repository files or shell history.

Run `psql -X -v ON_ERROR_STOP=1 -d payflow -f ops/upgrade-workers.sql` as the cluster administrator exactly once. Clear the temporary environment. Run `psql -X -v ON_ERROR_STOP=1 -1 -d payflow -f ops/grants.sql` as the schema owner. Check group membership, CONNECT, absence of legacy sessions and negative column permissions before resuming traffic. On any error keep admission closed. Resolve the failing step without resetting the data volume. The bootstrap script runs only for new volumes. The role upgrade is separate from the financial migrations.

## Image review

Local Trivy 0.77.0, vulnerability database dated 2026-12-31 UTC. Counts are package findings per image, with duplicates across packages and layers possible. A listed fix does not prove that a compatible replacement image exists. No exploitability assessment was performed.

| Local image ID prefix | Image | Critical | High | Medium | Low | Unknown | High or critical with fix listed |
|---|---|---:|---:|---:|---:|---:|---:|
| cf78e76683b9 | PostgreSQL 16 Alpine | 1 | 82 | 71 | 32 | 1 | 83 |
| 7f7d30b7fdd0 | Redis 7 Alpine | 0 | 13 | 17 | 13 | 0 | 13 |
| 63805ebb8d2b | Prometheus v3.5.0 | 5 | 120 | 138 | 13 | 2 | 119 |
| 83749231c383 | Grafana 12.4.2 | 7 | 185 | 212 | 120 | 3 | 190 |

Scan on a trusted host with `trivy image --image-src docker --scanners vuln --format json --output <private-file> <exact-image>`. Record the database timestamp, platform and selected digest. Keep raw reports outside Git. Review findings by affected component, reachable path, vendor advisory, fix availability and risk owner. Start with the critical Alpine and Go dependencies. Rebuild on reviewed base digests, test database and broker compatibility, run the entire workflow and rescan each platform. Block promotion on unreviewed high or critical findings, missing coverage, stale databases or unverified image provenance. npm audit covers a different dependency set.

## Promotion and rollback

1. Freeze a reviewed commit. Match its successful workflow SHA and checksummed API and web artifacts. Review image inventory, source changes, dependency reports, database role changes and evidence in [TEST_RESULTS](../TEST_RESULTS.md). Create a signed tag and release notes only after separate authorization.
2. Use an isolated host, a dedicated private database, default-deny ingress and egress, authenticated TLS and a restricted administrative network. Keep the dashboard, exporters, Docker socket, databases and broker unreachable from public clients. Allow the exact browser origin and one overwriting trusted proxy. Keep the drill overlays, demo secrets and lab mounts out. Leave callbacks disabled unless a private test receiver is approved.
3. Exercise the upgrade on a restored copy. Record preflight reconciliation, ledger fingerprint, outstanding deliveries, committed offsets and immutable image digests. Stop writes for cutover. Check readiness, synthetic payment and return using fictional accounts, one receipt per event, operator denials, queue drain, reconciliation and alerts before opening private access.
4. If checks fail, freeze admission and preserve evidence. Roll back application images only to a version compatible with current roles and schema. Keep idempotency records, financial history, keys, group offsets and outbox. Never rewind settled money to solve a service problem. A disaster restore needs its own reconciliation and explicit cutover decision.

## Required controls before wider access

- **Rotation.** Store versioned secrets outside Git. Assign owners, expiry and emergency procedures. Rotate each PostgreSQL login independently by provisioning a replacement with the same narrow membership, recreating only its service, checking health, draining old sessions and revoking the old login. Use maintenance downtime when fixed login names prevent overlap. Recreate bind mounts after replacements. Rotate TLS with chain, SAN and expiry checks. Rotate Grafana through its administrative credential mechanism. Changing an initial password file does not update a persisted database.
- **Signing.** Current JWT secrets are single active values. Schedule a coordinated cutover, revoke sessions and require sign-in again. Keep access and refresh keys independent. Inventory provider signing dependencies and pending deliveries. For merchant keys pause delivery and coordinate receiver and protected database updates, then confirm a signed synthetic event and reject a duplicate. Do not assume dual-key support. On compromise isolate immediately, invalidate affected sessions and keys, and investigate without logging payloads.
- **Recovery.** Define and approve RPO and RTO. An independent backup principal must ship encrypted base backups and continuous WAL to access-controlled, immutable off-host storage with separate recovery keys. Archive role definitions, deployment manifests and key versions separately. Monitor archive age and failures. Restore to a chosen timestamp on an isolated host and record actual loss and elapsed time. Compare ledger fingerprint, wallet totals, idempotency, session revocation, outbox, receipts, callback history and Kafka offsets before enabling writes. The local dump drill covers only a logical restore.
- **Alerting.** Route [Prometheus rules](alerts.yml) through an authenticated external Alertmanager and a tested on-call destination. Include ledger discrepancies, stale reconciliation, consumer or publisher failure, old missing receipts, queue age, dead letters, backup lag and certificate expiry. Add an independent dead-man monitor for total host loss. Test firing, escalation, acknowledgment and resolution with synthetic data. Use service and severity labels only. No external alert destination is configured here.
