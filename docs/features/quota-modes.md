# Exclusive usage limits

Released server/Admin behavior on 2026-10-22. Migrations 0014–0017 are applied to the existing production database, and the matching Worker and Tencent entry have passed deployment checks. The Mac 2.3.0 client is built at `dist/TokenX.app`; users need this supporting client for Credit mode. See [release-2.3.0.md](../releases/release-2.3.0.md) for artifact and update-feed status.

Each activation code has one mode: **No limit**, **Time**, or **AI credits**. A code cannot have both finite limits. API validation and database constraints enforce this. Existing activation codes, keys, bindings, token sources, expiry and time history are preserved.

## Time and total credits

- **Time** is a daily connected-time allowance. Each code keeps its own reset time in Beijing time (UTC+8), including the existing deferred-reset transition behavior.
- **AI credits** is a total assigned allowance. Used credits come from `license_credit_totals`, summed across all devices and all usage modes. Remaining credits are `max(0, assigned total − recorded use)`.
- Credit consumption never clears on midnight, a former reset boundary, reconnect, expiry renewal or mode changes. To add available credits, increase the assigned total. For example, 300 used out of 1,000 leaves 700; increasing the assignment to 1,500 leaves 1,200.
- Changing a credit cap preserves the stored Time reset schedule. Only a Time-mode reset edit changes that schedule. Credit mode has no reset controls or reset-request workflow in Support.
- Calendar-day credit aggregates feed the 7/30-day history charts. They describe usage; they do not replenish allowance. The deprecated `license_credit_periods` table is retained for historical compatibility but is neither written nor used for enforcement.
- Receipt deduplication, lifetime totals and calendar-day totals update atomically. Multiple devices share one total budget, with their consumption added together.
- Credits are estimates using recorded model prices. Missing cache detail is priced approximately and marked incomplete. Missing core usage or unknown pricing blocks further credit-mode requests until accounting can be resolved; the problem does not disappear the next day. Increasing the cap cannot repair unknown usage. An unknown-price model is rejected before inference in credit mode.

## Client and API contract

Canonical settings are `quotaMode`, `dailyLimit` (minutes in Time mode) and `creditLimit` (total assigned credits in Credit mode). Inactive limits must be null. New payloads reject the obsolete `dailyCreditLimit` field.

New clients declare `creditQuotaProtocol: 2` in challenges and signed usage messages. This distinguishes total-credit behavior from the earlier unreleased daily-credit prototype. Credit-limited activations without protocol 2 receive an update-required error; already-connected unsupported clients receive terminal authorization-changed at verification. Existing Time/No limit clients remain compatible.

Activation, renewal, status, credit acknowledgements and Admin queries expose an authoritative `quota` snapshot. Its scope is `daily` for Time, `lifetime` for Credit, and `none` for No limit. Lifetime snapshots have null period and reset fields. Their short `validUntil` is a verification deadline capped at plan expiry, not a replenishment date. Late telemetry can settle after expiry without restoring access.

The client orders lifetime snapshots by settings version and cumulative usage revision, checks session identity, and rejects invalid scope or allowance arithmetic. Older replies cannot restore spent credits. An acknowledgement announcing Time mode cannot grant time access until the matching time-policy snapshot arrives.

Before inference in Credit mode, the client confirms queued usage and performs a signed status check for the requested model. Completed requests are reported promptly. Offline, stale or unverifiable allowance pauses new requests while retaining activation. Exhausted Credit mode polls for administrator changes about every 50 seconds; it never schedules a daily refill. Time/No limit retain their existing reporting cadence. Corrupt or dropped usage remains an explicit accounting gap across dates and reconnects.

Already-admitted concurrent requests can finish above the allowance. This is approximate accounting in the supported client, not a guaranteed billing-grade spending ceiling or protection against modified clients and independently extracted upstream credentials. Model content is not routed through the licensing service. Manual Disable and plan expiry remain independent of quota settings.

## UI

Creation and Edit limit use the same exclusive selector. Only the selected mode's inputs are enabled and submitted. Credit mode says **Total assigned credits**, with no daily/reset clock. The Admin credit summary shows **Used / Remaining / Assigned / Devices**; date charts remain available. Only Time exhaustion is labelled **Daily limit**. Credit exhaustion uses a neutral **Credit limit** outline with no yellow dot. Approximation symbols are removed from numeric displays; textual estimation and coverage explanations remain.

The TokenX card preserves its established colors, paused appearance and Expires on row. Time mode displays daily connected time and its reset clock. Credit mode displays total credits used and remaining, with no reset row. Idle time does not consume credits. Exhausted and unverifiable states pause access and preserve the same card dimensions, without additional explanatory paragraphs inside the card.

No paid service or provider is introduced. Credit preflight and settlement add requests and D1 writes to the existing service usage; they do not change the Cloudflare plan or purchase capacity.

## Review and release

Build previews with `node scripts/build-credit-review.js`. All accounts and actions in `output/preview/admin-credit-preview.html` and `tokenx-credit-review.html` are simulated. The client page includes Time, Credit, paused, exhausted, missing-data, offline and unlimited states.

Release regression validation: **508 automated tests passed**, 9 Windows-specific tests skipped on macOS. All **12 isolated credit workerd/D1/EdgeOne checks passed**, with upstream calls mocked and disposable identities. Coverage includes lifetime consumption across dates, shared multi-device budgets, renewal, mode/cap changes, unknown usage persistence, old-client rejection, late settlement, migration preservation and policy ordering. Native Windows checks remain a Windows release requirement.

Production migrations `0014_ai_credits.sql`, `0015_credit_quota.sql` and `0016_total_credit_allowance.sql` are applied. Migration 0016 renames the prior daily-credit cap column while preserving values and records. The matching Worker/Admin assets and existing EdgeOne relay are deployed. Both production origins passed disposable activation, credit reporting and history checks, and all 18 existing activation records matched the pre-release baseline. Existing activation codes remain valid. Distribute the supporting 2.3.0 client before enabling Credit mode for a user; no new code is required.
