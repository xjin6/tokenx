# Per-code AI credit estimates

Status on 2026-10-22: credit accounting, mutually exclusive Time/Credit limits and the matching Admin UI are deployed through the existing Worker and Tencent entry. The Mac 2.3.0 client is built. See [quota-modes.md](quota-modes.md) for quota semantics and [release-2.3.0.md](../releases/release-2.3.0.md) for artifact and update-feed status.

## What is counted

The local TokenX proxy observes usage counters in successful inference responses (Responses JSON/SSE and Chat Completions JSON/SSE). It uploads only model ID, token counters, and completion time. It does not upload prompts, generated text, file contents, activation codes, or GitHub credentials. Device-bound session authentication is transmitted to the existing authorization service, as with time reporting, and is not saved in the telemetry queue.

Every activation code receives a cumulative **estimated** AI-credit total across its devices. Existing connected-time accounting remains independent. Credits begin with the updated client; old activity cannot be reconstructed and old clients remain untracked. Model discovery/probes bypass this inference accounting path, so their possible upstream cost is not attributed to a customer.

As of 2026-11-26 the Worker checks GitHub's Copilot price list daily. It can fetch the same official data from the GitHub documentation repository if the first source fails. On failure it keeps the last valid snapshot and retries the check the next hour. The bundled starting catalog is in `services/shared/ai-credit-pricing.json`.

- https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing
- https://docs.github.com/en/copilot/concepts/billing-and-usage/organizations-and-enterprises/billing
- Usage schema: https://developers.openai.com/api/reference/resources/responses/methods/create.md

1 AI credit = USD 0.01. Rates are USD per million tokens. Normal input excludes cached reads and separately priced cache writes. Reasoning tokens are already included in output. The server selects the context tier per request. Settled requests retain their original official price.

For an unlisted but recognizable OpenAI model the server chooses a comparable rate and marks its usage **Provisional**. The five-minute reconciliation task processes up to 32 pending batch/model/day groups per run. Once GitHub lists an exact price, it replaces the reference amount with the new per-request calculation, applying the signed difference to the original day and the account's credit usage. An identifiable model with complete counters but no initial reference is also eligible for later settlement. Missing input or output counts can still yield **Unpriced**. Missing cache details produce a partial estimate. Admin credit amounts are estimates of GitHub list-price usage.

The one-time November adjustment used the old reports for Beijing dates from 2026-11-18 through the server cutover. For each account and day, the reference uses ordinary input, cached input, cache writes and output at GPT‑6.2 Sol standard rates. The estimate assigns the fraction of those costs represented by unpriced requests, assuming similar average token use per request within each day. This adds a distinct **Historical estimate** to Admin reports only. The frozen daily amounts can be audited through `scripts/historical-credit-adjustment.mjs`. User allowances use the regular credit ledger.

## Reporting and storage

- Separate signed `POST /v1/credits`, on the existing Tencent EdgeOne → Worker → D1 path.
- Up to 50 observations per batch. Time/unlimited modes normally flush every five minutes, sooner when a batch fills. Credit-limited mode settles completed requests promptly and confirms pending reports before the next inference. Disconnect/exit performs a bounded best-effort flush.
- A durable queue lives in `~/.tokenx/ai-usage/`, outside the repo/OneDrive. It contains metadata only, no session or credential. Queued batches keep their UUID and exact records across retries and restarts.
- The Worker verifies the bound device's signature and current binding version. A batch receipt, cumulative total, and Beijing calendar-day totals update atomically in D1. Concurrent retransmits do not double count. A reused batch ID with different content is rejected.
- Reports can arrive after the plan expires, but reporting never grants model access or issues credentials.
- Records are accepted up to 30 days old. Deduplication receipts remain for 90 days. Local queue bounds and diagnostics make dropped coverage explicit; those missing requests cannot be reconstructed remotely.
- A definitive invalid-batch reply (including a timestamp made invalid by a computer-clock jump) retires that whole batch with a coverage-gap diagnostic, so later valid records can proceed. Network failures keep the original immutable batch. Acknowledgements must echo the expected batch ID.
- Counters use integer microcredits (one million microcredits per credit). No paid service or additional provider is introduced. Reporting adds requests and D1 writes to the existing free-tier usage.
- An administrator accounting reset stores a per-license cutoff. Delayed batches completed before that cutoff are acknowledged for idempotence but do not repopulate cleared totals or daily history. A zero baseline is distinguishable from an account that has never been tracked.

## December 2026 baseline

On 2026-12-01 the online connected-time and AI-credit ledgers were reset for all 19 existing accounts. The reset removed online daily history, request receipts, repricing details and the earlier internal historical estimate while retaining every account setting, binding, expiration and allowance. The reset boundary is Beijing 2026-12-01 09:00:37. Activity completed after that point accumulates under the new baseline; the pre-reset database and usage tables are retained privately offline.

## UI

Admin adds **AI credits** immediately after Total time. A dash means no usable estimate; tooltips and the history table identify partial coverage. Credit displays have no approximation symbol or decorative warning dot. Row actions are **Renew**, **Disable/Enable**, and the existing Delete icon. Expires shows only the date. Code and copy icon are closer together.

Clicking Total time or AI credits opens the same usage dialog on the matching **Time / AI credits** tab. The tabs share the account header, device controls, 7/30-day selector, chart and daily table. The credit tab reads `license-credit-history` through the existing authenticated Admin transport. Today and range estimates use stored Beijing calendar-day aggregates; connected time continues to use each customer’s reset periods. When the account uses a credit cap, the summary shows lifetime Used, Remaining, Assigned and Devices; otherwise it shows calendar-day use and the selected range total. Calendar-day charts never replenish the assigned allowance. Missing reports remain unknown, explicit measured zero stays zero, and incomplete/unpriced requests retain textual coverage explanations. The history-only change required no extra upload data; the subsequent optional total-credit mode adds migrations 0015/0016 and requires `creditQuotaProtocol: 2`, as documented in quota-modes.md.

TokenX shows **Expires on** in the existing Codex card, in Beijing time and 24-hour format. It shows **No expiration** only for an explicit server null; absent metadata shows a dash. This is the plan expiration, not the temporary token's expiration. Activation/renewal and the existing usage/status reports refresh it.

## Local review

Run `node scripts/build-credit-review.js`, then open:

- `output/preview/admin-credit-preview.html`
- `output/preview/tokenx-credit-review.html`

These pages use simulated data and in-memory actions. The client preview exercises the shipped UI handlers with a local transport adapter. No activation code or admin password is required.

The real workerd/D1/relay check is `node scripts/check-ai-credits-local.mjs`; it uses isolated storage, disposable identities and mocked GitHub. It covers additive migration, concurrency, multiple devices, real client parsing/reporting, incomplete data, full batches, expiry sync, transaction rollback and cleanup. Native signature tests use disposable test namespaces; the updated macOS signing helper has been compiled and checked. Windows native execution still requires Windows.

Release regression validation: **508 automated tests passed**, with 9 Windows-specific skips on macOS. All **12 isolated credit workerd/D1/relay checks passed**. These cover additive migrations, concurrent retries, multiple devices, actual observer/reporter transport, historical totals, full batches, rollback, expiry and the total-credit preflight/settlement lifecycle. Upstream calls are mocked and no real credentials are used in those isolated checks. Production checks at both origins also passed with disposable records, without model inference or real customer messages. See [quota-modes.md](quota-modes.md) for total-credit semantics and compatibility.

## Production release

1. Migrations `0014_ai_credits.sql`, `0015_credit_quota.sql` and `0016_total_credit_allowance.sql` are applied to the existing production database. Migration 0016 preserved allowance values while renaming the cap column for total-credit semantics.
2. Worker `eacb2b78-a52b-4344-a7b1-8ebf8388e974` deployed the matching Admin assets with existing variables retained. All 18 existing activation records matched the pre-release baseline.
3. The existing EdgeOne entry forwards `/v1/credits` with its route-specific 64 KiB limit and replay-safe retries. Authority and public-entry verification reports are saved in `output/release-2.3.0-*-verification.json`.
4. The reviewed Mac 2.3.0 app is built and signature-verified at `dist/TokenX.app`. Existing activation codes and device identities are retained. Users must install the updated client for per-code credit reporting; previous usage cannot be reconstructed.
5. This release did not build or execute a Windows package. Native Windows validation/build must run on Windows.

Rollback can restore the preceding application code and retain the additive tables. Do not remove existing activation/time records or stop a running Kobashi/TokenX instance.
