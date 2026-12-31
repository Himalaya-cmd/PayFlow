# PayFlow API guide

Use [OpenAPI 3.1](openapi.yaml) for routes, authentication and request shapes.
All paths below start at /api/v1. Use an authenticated bearer session except
for the signed provider endpoint. Browser requests must follow the configured
origin and send X-PayFlow-CSRF with value 1 on writes. Use credentials for
cookie operations only. Never store a token in a payment URL.

## Recovery rules

Use a fresh UUID per intended top-up, checkout or return. A transient error,
429, ambiguous disconnect or 5xx requires the original UUID and identical
terms. On 409 inspect the original request before proceeding. A customer
transfer key is scoped to the sending wallet. Funding keys are scoped to
the wallet, checkout keys to the payer, return keys to the original transaction,
and merchant references to the merchant. Use integer INR paise.

| Operation | Input and response |
|---|---|
| POST /operations/topups | Send amountPaise, idempotencyKey and scenario. 201 returns the current intent, including id, status and nullable transactionId. Check status even on 201. |
| GET /operations/topups | Latest 50 intents belonging to the caller |
| GET /operations/topups/{id} | One owned intent with createdAt and nullable resolvedAt |
| POST /provider/events | Simulator signature required. JSON eventId, intentId, amountPaise and outcome. A duplicate returns 200 with duplicate true. Conflicts return 409. |
| GET /operations/payments/{id}/returns | Participants get the original amount in decimal paise text, canReturn and successful items. Each item identifies the compensating transaction. |
| POST /operations/payments/{id}/returns | Only the receiving owner. For refund include amountPaise. For reversal omit the amount. A 201 is a new or replayed compensation. A 422 carries the saved rejection, limit or declined. |
| POST /gateway/merchant | Name of the simulated business in name. Returns id and name. One independent INR wallet per shop. |
| GET /gateway/merchant?offset=0 | Owner only. Page of 50 orders and up to 30 active UTC sales dates. Aggregates and settlement balance are decimal paise text. Net is after successful returns. |
| POST /gateway/orders | Use reference, amountPaise and expiresIn seconds. Returns the order and checkout URL. Reusing the reference with different terms returns 409. |
| GET /gateway/checkout/{id} | Authenticated order preview. Status open, expired or paid. The transaction ID is only visible to the payer and merchant owner. |
| POST /gateway/checkout/{id} | Only idempotencyKey. A paid order returns a server-issued transactionId to the successful payer. No destination or amount override is accepted. |
| GET /access | Customer entitlements merchant, operator and canReplay |
| GET /operator?id={transactionId} | Operator only. Omit the filter for 50 recent decisions. Includes queue health, last 10 reconciliation runs, 50 outstanding dead letters and 25 audit events. Only the marked lab adds the lab field. |
| POST /operator/replay | Requires replay privilege. Send target UUID and action merchant_retry or notification_retry. 204 after commit. 409 for ineligible or already handled work. |

## Simulated top-up

~~~json
{
  "amountPaise": 12500,
  "idempotencyKey": "ab6d6cdc-9dae-4df2-956f-e25616be82bd",
  "scenario": "duplicate"
}
~~~

The simulator delivers the same signed success twice for duplicate delivery. The other
scenarios are success, failure and timeout. A timeout leaves the intent
pending. A signed result binds the exact amount and intent. See
src/modules/operations/provider.ts and tests/operations-money.test.ts for
the timestamp and raw body checks. Only a completed transaction moves money.
There is no endpoint for bypassing provider verification.

## Merchant order

~~~json
{"reference":"BOOK-204","amountPaise":12500,"expiresIn":900}
~~~

After onboarding, submit this to /gateway/orders. Give the URL to a second
signed-in wallet. A redirect cannot confirm payment. Use the transaction ID
returned by the server when requesting a partial return.

~~~json
{
  "kind":"refund",
  "amountPaise":2500,
  "idempotencyKey":"0a6a20f3-e8a1-46ea-a26b-60800bc466ed"
}
~~~

The original receipt still shows 12,500 paise. A separate transfer for 2,500
paise compensates it. Consult the merchant dashboard and the returns list for
net value. See [delivery operations](ops/RUNBOOK.md#simulated-merchant-delivery)
for callbacks, retries and quarantine.
