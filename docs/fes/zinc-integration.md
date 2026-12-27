# Zinc purchasing adapter (test mode only)

Code: `packages/backend/convex/procurement/zincTypes.ts` (contract),
`zincSandbox.ts` (transport), `zincSnapshot.ts` (parsing and sanitizing).
Tests: `packages/backend/tests/zinc.test.ts` (scripted fetch) and
`tests/zincSandbox.test.ts` (real Zinc test mode, opt-in).

Sources checked 2026-12-23/24: `https://api.zinc.com/openapi.json`
(revision `2026-12-23`), zinc.com/docs v2 pages (Create Order, Idempotency,
Sandbox & Testing, Retailer Accounts, Retailer Credentials, Webhooks, Agent
Sandbox), zinc.com/link and zinc.com/faq, plus live sandbox calls.

## What is supported

| Capability | Status |
| --- | --- |
| Create an order (`POST /orders`) in Zinc test mode | Supported |
| Read and track an order (`GET /orders/{id}`) | Supported |
| Recover an order after a lost response | Supported (see below) |
| Live mode (`zn_live_` keys, `X-Test-Mode` on live keys, wallet) | Refused in code |
| Ordering on a company's own retailer login | Not supported (see gaps) |
| Cancel, returns, webhooks, wallet, bulk | Not built |

Every result carries `mode: "test"` and `placedOn: "zinc_sandbox_account"`.
Test mode places nothing at a retailer and charges nothing. It must be shown
to people as test mode. It is not a stand-in for live ordering.

## Contract

```ts
const client = createZincSandboxClient({ apiKey }); // zn_test_ only
placeZincOrder(client, intent): Promise<ZincPlacement>
getZincOrder(client, zincOrderId): Promise<ZincOrderSnapshot>
findZincOrderByIntent(client, idempotencyKey): Promise<ZincOrderSnapshot | null>
newZincIdempotencyKey(): string
```

- `ZincOrderIntent`: `idempotencyKey` (max 36 chars), `account: { kind: "zinc_sandbox" }`,
  `products[]` (https URL, quantity 1 to 100, optional `variant`), `shippingAddress`,
  `maxPriceCents`, optional `poNumber`. Checked before any request.
- `ZincPlacement`: `outcome` is `created` or `recovered`, plus the order snapshot.
- `ZincOrderSnapshot`: id, mapped `status` (`queued`, `placing`, `placed`, `failed`,
  `cancelled`, `cancelled_by_retailer`, `unknown`), raw `zincStatus`, `terminal`,
  merchant order ids, `totalCents`, `failure` (safe code only), items, shipments,
  `delivery` rollup, timestamps in UTC.
- `ZincError`: fixed message, `code`, `retryable`, optional safe `zincCode`.

Wiring rules for the caller: persist the intent row with its key before calling;
retry with the same key, never a new one; store `zincOrderId`; poll
`getZincOrder` until `terminal`, then until `delivery` is `delivered`.

## Idempotency and recovery

The key is sent as the `Idempotency-Key` header, the `idempotency_key` body
field and `metadata.fes_intent_key`. Network errors, timeouts, 429 and 5xx are
retried up to 3 times with the same key. A `409 already_exists` or exhausted
retries lead to recovery: list orders by `metadata_key=fes_intent_key`, then
read the match with `GET /orders/{id}`. If nothing is found the call fails with
`submission_unconfirmed` (retryable): try later with the same key.

Observed in the sandbox, against the docs:

- The 409 replay body names the key (`details.identifier`), not the order. The
  OpenAPI text says `details.order_id`. Recovery does not depend on either.
- `GET /orders?metadata_key=...` returned a `retailer_credentials_id`
  (`zn_acct_...`) for an order that `GET /orders/{id}` reports as `null`, on a
  sandbox key with no saved accounts. List rows are used only for the id.
- The out-of-stock test product fails with `out_of_stock`; the docs say
  `product_out_of_stock`.
- Carriers come back upper case (`USPS`) and timestamps have no zone.

## Sanitizing

Snapshots never include the shipping address, phone, team emails, payment or
Stripe ids, delivery proof URLs or metadata. Zinc's error wording is not
copied into messages; only a snake_case `zincCode` is kept. The API key is
held in memory by the client and never logged or returned. A snapshot that
reports a saved retailer login is refused with `account_mismatch`, so a Zinc
order is never relabelled as a company order or the reverse.

## Gaps: company retailer logins

Zinc documents two ways an order is placed:

1. Zinc's own accounts or guest checkout (default when no
   `retailer_credentials_id` is sent). Not a company login.
2. Bring your own account: `POST /managed-accounts` stores the retailer email,
   password, TOTP secret and optionally the card number with Zinc, plus email
   and SMS forwarding for codes. Orders then pass `retailer_credentials_id`.
   This is the managed-credentials path.

Zinc Link (zinc.com/link) is the per-customer path: a Zinc-hosted sign-in sheet,
the app receives an account id and a revocable token, never the password. It is
early access ("Book a call"), with no endpoints in the OpenAPI document or the
docs index. No other documented production path connects a company's own
vendor login without handing the credentials to Zinc through
`/managed-accounts`.

Not to confuse: `payment.mode: "link"` and the agent "Pay with Link" rail are
Stripe Link card payments. They pay for an order; they do not sign in to a
retailer account.

Until Zinc Link access exists, the adapter offers only the explicit test route.
A live route would need: a Link account reference type, a check that the order
came back on that account, a live key held server-side, and spend approval.

## Running the real test-mode check

```sh
cd packages/backend
ZINC_SANDBOX_E2E=1 bun test tests/zincSandbox.test.ts
```

It mints one sandbox key (no account, no email) held only in the process, or
reuses `ZINC_SANDBOX_KEY` if set. Zinc allows 5 mints a day per IP and the
key lasts 7 days after last use. It orders Zinc's test products to Zinc's
sample address. Without the env flag the tests are skipped.

## Beta product boundary

Store search uses Zinc's public search tool for Amazon US, Home Depot and Lowe's, both in chat (`search_stores`, in `convex/storeSearch/`) and in the search box on a purchase request (`storeSearch.everyStore`). Only the search words and the store are sent, and links and email addresses are refused. Chat is stricter: the assistant's searches are limited to 10 words and 80 characters, and one goes out by itself only when every word was typed by the person, was already sent from that chat, or is a plain trade word. Any other search waits for the person to press Search. The application accepts supported Grainger product links but does not search Grainger. No model or browser action has a Zinc ordering key. Review submits a request to the current team only; approval reserves manual checkout for one buyer. The buyer records a vendor receipt after checkout. Tracking in Orders is team-entered, not a live Zinc feed. No stored-value wallet or linked company login is implied.

The opt-in tests passed against Zinc test mode on 2026-12-24 UTC, including lost-response recovery, delivery tracking and failures. That verifies the isolated adapter, not a production transaction. Do not run those tests in normal CI or use production credentials.
