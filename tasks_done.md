# PayFlow progress

See [setup](PROJECT_STATUS.md), [verified runs](TEST_RESULTS.md),
[design trade-offs](DECISIONS.md) and [study guide](LEARNING_NOTES.md).
The historical M2 failure list has been superseded by the full integration suite.

| Stage | Implemented | Where to look |
| --- | --- | --- |
| Foundation | PostgreSQL pool, transactional migrations and isolated integration tests | src/shared/database, tests |
| M1 | Registration, login, protected routes and atomic wallet creation | src/modules/auth, src/modules/wallets |
| M2 | Locked transfers, integer paise, double-entry history and detail | src/modules/transfers |
| M3 | Durable payment requests, matching retries, terminal outcomes and reconciliation | src/modules/transfers, SQL migrations |
| M4 | Transactional outbox, Kafka workers, deduplicated receipts and dead letters | src/shared/events, src/modules/notifications |
| M5 | Session security, CSRF, controls on request rates and payment risk, roles and demo provisioning | openapi.yaml, ops/grants.sql, src/cli/demo.ts |
| Browser | React wallet, confirmation, recovery, history, notifications and account controls | frontend/src, frontend/tests, frontend/e2e |

| M6 | Private Docker stack, release gates, bounded monitoring, k6, recovery and restore rehearsals | .github/workflows/verify.yml, src/shared/metrics.ts, ops/RUNBOOK.md, ops/MEASUREMENTS.md |

Independent review of the deployment and measured evidence is next.
PayFlow only simulates transfers. Never use real credentials or funds.
