# PayFlow operations

## Quick demo and existing installations

The [interactive demo](../README.md#private-demo) uses payflow-v1-demo,
ops/local and 172.30.75.0/24. Use the same checkout on subsequent starts.
The separate fault rehearsal uses payflow-v1-drill and 172.30.74.0/24.
Stop one before starting the other. Keep older drill volumes and keys
together, outside either new installation. Never reuse a project name for
an unrelated dataset. Do not run outages against an interactive demo.

The self-signed localhost certificate lasts three days. To renew, stop
the demo and create a new matching cert and key in a protected temporary
directory with the OpenSSL arguments from [lab.mjs](lab.mjs). Check the
SANs and fingerprint locally. Replace only ops/local/secrets/cert and key,
restore their restricted parent and mount permissions, then start and verify.
Never bypass TLS verification globally. See the [release plan](RELEASE.md)
for the required worker role upgrade and service rotation procedures.

## Rehearse on a private Docker host

Use Node 24, npm, Docker Compose v2.24 or newer, OpenSSL 3 and Chrome.
Check the Docker context first. The outage runner operates on the local
project named payflow-v1-drill. The override adds a marker that the driver
and database restore script check before running. Reserve that project
name solely for this exercise. Use a separate checkout for real deployments.
On Windows the bootstrap uses Git for Windows OpenSSL. Run from the project
root after both npm installs. This deployment has its own network, roles,
topic, database, configuration and named volumes. Only use a Docker host
and source tree you control. Reserve ports 8443 and 3301 on loopback.

```powershell
npm ci
npm --prefix frontend ci
node ops/lab.mjs
$files = @('-p','payflow-v1-drill','--env-file','ops/private.env','-f','ops/production.yml','-f','ops/drill.yml')
docker compose @files build api web
docker compose @files up -d --wait --wait-timeout 300
docker compose @files ps -a
node ops/https-smoke.mjs
node ops/drill.mjs load
node ops/drill.mjs recovery
node ops/verify-monitoring.mjs
Get-Content -Raw ops/restore-drill.sh | docker compose @files exec -T postgres sh -s -- payflow-v1-drill
Get-Content -Raw ops/check.sql | docker compose @files exec -T postgres psql -v ON_ERROR_STOP=1 -U provisioner -d payflow
docker compose @files stop
```

On Bash, use the files array and shell redirection from
[verify.yml](../.github/workflows/verify.yml). The private stack has
no dependency on the development Compose file. The fixture override
in [drill.yml](drill.yml) sets PAYMENT_LIMIT to 22 for this API and
marks its database disposable. The regular stack uses 120. Use the fixed
drill project only on a dedicated local Docker context. The drill creates
simulated **opening** balances, stops services and preserves all history.
Start with an isolated installation. Keep user accounts out of it. Extra
runs add distinct wallets and decisions. Reuse the same project, secrets
and cluster ID to resume. Stop keeps volumes. Keep dumps outside Git.

The helper in [lab.mjs](lab.mjs) generates random secrets and a three-day
localhost certificate once. The Linux directory is mode 0700. Compose file
mounts preserve host permissions, so individual files inside that directory
permit other container UIDs to read their **assigned** mounts. Restrict
Windows ACLs to the operator. Avoid sharing the workspace, Docker socket,
K6 runner or administrator terminals. Short-lived drill bearer credentials
exist in the temporary runner environment. Inspectors with Docker privileges
can read them. The HTTPS check trusts only the ephemeral certificate key in
its browser process. Use a trusted certificate chain for regular deployment.

## Start a private installation

1. Use a dedicated single host with protected volumes. Install Docker Compose,
   arrange independent file secrets with an approved secret manager and prepare
   an exact HTTPS origin. Use the names at the end of [production.yml](production.yml).
   The admin, migration, API, outbox, notify, merchant, reconcile, signing, refresh and Grafana files each
   require independent high-entropy values. Use at least 32 random bytes encoded
   as hex. Mount the TLS chain and matching private key as cert and key.
   Provide secret files readable by their assigned container UID and protect the
   parent directory. Restrict Docker daemon access. Mounts are local file binds.
2. In ops/private.env set BROWSER_ORIGIN, RELEASE and CLUSTER_ID. Use an HTTPS
   origin without a path or trailing slash. RELEASE identifies both images.
   CLUSTER_ID is a persistent base64url-encoded 16-byte identifier. Use one
   per installation. Never reuse the lab credentials or certificate. Store and
   recover role identities and secrets separately from the database archive.
3. Verify the main-branch artifact and provenance on a trusted host. Check
   `sha256sum -c payflow.tar.gz.sha256` before `docker load -i payflow.tar.gz`.
   The checksum detects damage. Verify the repository, run and SHA through
   GitHub separately. Set RELEASE to the matching full main SHA. Use
   `docker compose --env-file ops/private.env -f ops/production.yml config -q`.
   Inspect the image inventory and evaluate current OS advisories before promotion.
4. Freeze writers and drain all workers. Take a consistent backup before an
   upgrade. Start postgres and kafka with `up -d --wait postgres kafka`.
   Use the same Compose prefix with `run --rm --no-deps migrate`, then
   `run --rm --no-deps setup`. Check for a successful exit from each.
   Run `up -d --no-build --wait --wait-timeout 300` and examine `ps -a`.
   Both bootstrap jobs must exit zero. Verify the dashboard and TLS, then
   resume traffic. The API can admit transfers during a later Kafka outage.
   An empty installation still needs an initial topic setup before delivery.
5. Use the loopback HTTPS listener over a private tunnel. Only the reverse
   proxy should reach the API. The proxy overwrites forwarded address headers.
   A second proxy requires an explicit trusted proxy configuration and a
   test of caller IP attribution. Host NAT can combine authentication counters.
   Configure the exact HTTPS site and port consistently. Production builds
   use same-origin /api/v1. VITE_API_ORIGIN is public. Keep it unset for this image.
6. For rollback, stop writers, retain data and select the previous verified
   image SHA only after verifying compatibility with the applied schema.
   Prefer a reviewed forward migration. Keep PG data, broker metadata and
   consumer offsets together. A restore across a different point in time
   requires an event recovery plan and reconciliation before resuming writes.

## Observe and respond

Grafana is on http://127.0.0.1:3301, with user admin and the local Grafana
file credential. Use a private tunnel. Keep the administrator credential in
the password manager. Use individual viewer accounts for routine review.
Prometheus and the process exporters have no host port mappings. Grafana
uses [the internal datasource](grafana/datasources/prometheus.yml).
Run `node ops/verify-monitoring.mjs` as the rehearsal operator after traffic
has settled. It authenticates to Grafana and verifies actual PromQL results.

- For HTTP errors inspect status-class rates in [wallet.json](wallet.json)
  alongside p95 latency and throughput. During idle intervals latency can be
  undefined. Check scrape health before treating a zero rate as meaningful.
- Compare pool utilization with the waiting-client gauge in src/shared/metrics.ts. Check timeout, rollback
  and unknown commit counters. An unknown outcome requires replaying the same
  key and terms. Never generate a replacement key on a timeout.
- If pending work and oldest age keep growing, check PostgreSQL, the publisher,
  broker metadata and consumer. Worker readiness means the most recent batch
  succeeded or the consumer connected. A stalled consumer may still be marked
  ready. Check publications against receipts, last progress, dead letters and
  the broker group offsets. A retry lease can delay a restart. See the M4
  replay procedure. Reconcile receipts before an operator replay.
- The API uses /health for process checks and /ready for pool connectivity.
  Health probes run inside containers. Readiness excludes Kafka. On SIGTERM,
  Compose allows 40 seconds for work to finish. The process deadline is
  30 seconds. An interrupted commit still needs the original key on retry.
- For cash integrity run [check.sql](check.sql) as the owner against a
  consistent snapshot. Investigate every discrepancy. Preserve receipts,
  original entries and migration provenance. Only approved compensating
  operations may correct posted amounts.

## Backup and restore

Quiesce writers and confirm all committed events have receipts. Record the
ledger fingerprint and currency totals before the backup. The following
example runs **inside the PostgreSQL service** using administrator access
and a protected external backup mount at /backup. Use a fresh name for
every file and an isolated recovery server with matching provisioned roles.

```sh
umask 077
export PGUSER=provisioner
pg_dump -Fc -d payflow -f /backup/payflow-UNIQUE.dump
pg_restore --list /backup/payflow-UNIQUE.dump
createdb -O wallet_owner restore_UNIQUE
pg_restore -e -1 -d restore_UNIQUE /backup/payflow-UNIQUE.dump
psql -X -v ON_ERROR_STOP=1 -d restore_UNIQUE -f /backup/check.sql
```

Stage check.sql separately as a read-only file. Encrypt backups, protect
their keys separately, copy them off-host and verify periodic restores.
The drill in [restore-drill.sh](restore-drill.sh) uses a private temporary
directory, compares before and after SQL fingerprints and cleans up its
own temporary copy on success. A dump contains account and ledger history.
Any partial restore must remain quarantined. Keep the original database
intact. Confirm the restored roles and object ownership before cutover.
After a database recovery, invalidate sessions potentially restored from
old data. Check Kafka offsets, durable receipts and event identities against
the restored timeline. A local logical backup alone provides no point-in-time
recovery, replication, independent storage or measured recovery objective.

## Deployment boundary

This is a single-host simulator. PostgreSQL and KRaft each have one instance.
Kafka uses plaintext inside the trusted private Docker network. The isolation
boundary is the host. Use authenticated, encrypted broker and database links
before spanning hosts. Public traffic, external payment processing, automated
secret rotation, high availability, paging, and automatic promotion require
additional operational work and authorization. Existing cookie, CSRF,
origin validation, consumed refresh digests, PostgreSQL rate controls and
fraud limits remain in effect. Treat an XSS as a risk to the in-memory
access token and the local pending intent. Registration conflict responses
can disclose account existence. Never log request bodies, credentials or
payment descriptions. Upgrade volatile dependencies through reviewed pins
and rerun the complete rehearsal before changing release digests.

## Review references

The [PostgreSQL logical backup guide](https://www.postgresql.org/docs/16/backup-dump.html)
explains database archives and cluster roles. [Compose secrets](https://docs.docker.com/compose/how-tos/use-secrets/)
describes per-service mounts. Review the [cookie attribute rules](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie)
and [OWASP CSRF guidance](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
when changing the browser or TLS boundary.


## Simulated merchant delivery

Run npm run worker:merchant with the wallet_merchant database login and
MERCHANT_RECEIVER pointing at an operator-controlled private HTTPS
simulator or an HTTP listener on 127.0.0.1. Never use an external
provider. Without the worker these events remain queued. Transfer
notifications use the existing independent Kafka path. The receiver
needs a securely provisioned copy of its merchant signing_key. The
browser never receives that key. Protect backups containing these keys.
Verify PayFlow-Signature as hex HMAC-SHA256 over PayFlow-Timestamp
(Unix seconds), a dot and the exact request bytes. Reject stale requests
and deduplicate by event id before returning 2xx. No redirect is followed.
The four-second timeout and 30-second lease allow recovery after crashes.
After five unsuccessful responses inspect merchant_deliveries.dead_at.
Retries are spaced at 1, 2, 4 and 8 seconds plus polling and HTTP time.

## M9 access and reconciliation

For existing dedicated pre-M9 deployments run ops/upgrade-review.sql once
as the cluster administrator before applying grants. Fresh clusters already
include that group. Confirm public schema CREATE is revoked from PUBLIC.
Apply V018 and ops/grants.sql as owner. The review role receives only
reporting views, saved results, audit history, operator membership and the
narrow replay procedure. In a dedicated local developer cluster the
administrator can provision the same groups using ops/create-roles.sql
and ops/grants.sql. Use a distinct deployment database for the Compose
rehearsal. Do not duplicate cluster roles.

Only a database administrator or owner provisions application operators.
Verify the individual account UUID independently. In psql set the variable
operator_id to that UUID, then run the grant below. The default is read-only.
Grant replay separately after authorization. DELETE the membership to revoke.

~~~sql
INSERT INTO operators(user_id) VALUES (:'operator_id');
-- Optional independent grant
UPDATE operators SET can_replay=true WHERE user_id=:'operator_id';
~~~

Check the Operations link in Overview. Search by transaction UUID. Review
fraud counts, publication and receipt timestamps. Requeue only after
confirming the cause. Unknown or malformed deliveries stay quarantined.
Merchant retry can duplicate HTTP delivery. Recipients must deduplicate.
Monitor operator_audit and protect it with the database backup.

The reconciliation service checks every 60 seconds. Monitor both
payflow_reconciliation_issues and payflow_reconciliation_last_seconds.
Investigate any nonzero result and pause writers if necessary. Archive the
report and use reconciliation_issues for all rows. The saved report samples
100. No repair happens in the worker. Configure a private alert destination
separately. The Compose configuration evaluates rules locally only.

Redis runs on the internal network. When unavailable the API uses fresh
PostgreSQL queue counts and request_limits. Observe payflow_redis_fallbacks_total,
payflow_redis_hits_total and payflow_redis_misses_total. A payment burst can
straddle independent windows. Losing Redis cannot erase any payment key.
Do not expose Redis, the exporter or direct API externally. The proxy is
assigned 172.30.73.250 on 172.30.73.0/24. Choose an unused subnet and update
both the static address and TRUSTED_PROXY_IP together if this range overlaps.
With no TRUSTED_PROXY_IP the API ignores forwarded client IPs.


## Payment Reliability Lab

Never place this overlay on a shared or live cluster. First finish the
private rehearsal above with the exact named project and fixture marker.
Keep the development installation separate. Do not create personal accounts
on this cluster. Restart the same named volumes using the same secrets.
The guard checks local Docker context, both marker values, database identity
and fixture accounts. The driver uses fixed commands, fixed targets and
loopback TLS. The API only reads a mounted report. There is no run endpoint.

~~~powershell
$lab = $files + @('-f','ops/reliability.yml')
New-Item -ItemType Directory -Force ops/results | Out-Null
docker compose @lab up -d --wait --wait-timeout 300
node ops/drill.mjs lab
node ops/drill.mjs inspect
node ops/verify-monitoring.mjs
docker compose @lab stop
~~~

For a longer run set SOAK to 1 before the driver. Each k6 leg then lasts
five minutes. Fresh fixture pairs sign in before the two longer legs.
If those legs approach the 15 minute token lifetime, authentication errors
fail the run. The lab increases throttle and velocity thresholds
only for its own API to admit the concurrent burst. The earlier load mode uses
the fixed PostgreSQL limiter to verify exact boundary decisions independently
of Redis refill time. Remove the lab override before testing those limits.
After any failure check that Redis, Kafka and both workers are healthy and
drained. Keep the original volume. A partial report lacks finishedAt.
Use ops/results/latest.json locally or inspect it in Operations on the
marked stack. No Docker access is required from the browser. Results are
generated artifacts and stay out of Git. Never share volumes or secret files.

## Audit follow-up

Complete the [worker upgrade](RELEASE.md#worker-upgrade) before applying ops/grants.sql as schema owner. This
removes whole-table merchant privileges from the API role. Only the
payflow_merchant group can read signing keys among the runtime groups. Use
`npm run worker:reconcile -- --once` for a scripted check with wallet_reconcile
credentials. Exit 0 means a clean run, 2 means recorded discrepancies,
and 1 means the check failed. Inspect all nonzero exits. A scheduled
worker keeps polling after reporting an error.
