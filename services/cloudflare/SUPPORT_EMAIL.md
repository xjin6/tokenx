# Customer support email notifications

Notifications use the existing Worker and D1 database, with no SDK, Queue, or
additional Cloudflare service. Production was enabled on 2026-10-08 with version
`f14701eb-38be-438a-901d-b527146f8cd5` at 100% traffic. The checked-in configuration
also enables email. The existing Tencent EdgeOne entry is unchanged.

The one synthetic live test is marked `Delivered` in Resend; the owner confirmed it arrived in Outlook Junk. Its license, ticket, sessions and
outbox record have been cleaned up. The provider receipt is preserved in
`output/support-email-setup.json`, which contains no API keys. Six checks against
the canonical entry passed.

## Configuration

Production migration `0008_support_email.sql` is applied and
`notify.tokenx.dns.army` is Verified in Resend. A new environment must apply that
migration and verify its sender domain before enabling these bindings:

| Binding | Value |
| --- | --- |
| `SUPPORT_EMAIL_ENABLED` | Wrangler variable currently set to `1` in production and the repository. `0` or an absent binding disables new notifications and delivery. |
| `SUPPORT_EMAIL_FROM` | Variable or secret containing a bare address on the verified domain, such as `notifications@notify.tokenx.dns.army`. The sender address is public. |
| `RESEND_API_KEY` | Resend sending API key stored as a Worker secret. |

Production rejects `resend.dev` senders. The recipient is fixed in code to
`xjin6@outlook.com`; request fields cannot change it. No past customer activity
is backfilled when the feature is enabled.

Only the version actually serving traffic controls production behavior.
Version-only uploads and `wrangler versions secret put` do not deploy production
traffic or triggers.
The latter patches the latest uploaded version, so inspect the final returned
version ID after adding secrets. Do not assume an earlier preview alias follows
the new version. Version URLs share the configured D1 database; they are not
isolated test data stores.

The email body uses blank-line-separated Type, Customer, Content, Ticket and
Time fields, followed by the administrator link. Customer Content is the exact
accepted message from that event, retaining its line breaks. Replies send only
the new reply; actions with no message use an action description. Labels still
redact common credentials. Message text is intentionally included verbatim;
service credentials and ticket titles are not added to it.

Apply `0009_support_email_content.sql` before deploying this template. Each event
snapshots its content in the guarded transaction, so later messages cannot alter
its payload. NULL content identifies pre-update events: their old template is
preserved for stable idempotent retries.

## Delivery behavior

Successful customer create/reply/reset-edit/resubmit/withdraw/resolve/reopen
operations insert an outbox record in the same guarded D1 transaction. Admin
actions and system settlement do not notify. `waitUntil()` attempts immediate
delivery without blocking the API on the mail provider. The separate five-minute
cron retries at most three due notifications; the hourly cleanup stays hourly.
Both production triggers are deployed: `*/5 * * * *` for email retry and
`17 * * * *` for cleanup. Production cron does not invoke a Version URL directly,
but it can process pending test events because those versions share the D1
outbox. Inspect that queue before creating another test submission.

Each network request has an eight-second timeout. Redirects are not followed.
A successful provider response must contain a nonempty ID in at most 8 KiB of
JSON. Only that ID is retained; provider diagnostics and credentials are never
logged. `sent` means accepted by Resend, not confirmed inbox delivery.

The shared D1 budget permits at most 90 attempts per UTC day and 2,700 per UTC
calendar month. Failed attempts also consume budget. Exhausted budgets defer
pending records; no plan is upgraded. Other uses of the same Resend account are
not included in this feature's budget.

Retries retain the event ID as the Resend idempotency key and preserve the
original sender and metadata. An ambiguous acceptance becomes `needs_review`
after 23 hours, before Resend's 24-hour idempotency window expires. Idempotency
conflicts also require review. Do not reset these records blindly: first check
Resend for the original acceptance. A missing/invalid key leaves records queued.
Changing a sender after the first attempt does not rewrite that event's sender.

Deploying a version with the enable flag set to `0` stops new enqueueing and
delivery, while preserving existing pending records. Re-enabling resumes their
normal retry handling; it does not backfill actions performed while disabled.

This deduplicates delivery attempts for one committed event. The support API
does not provide client request idempotency: repeating a POST can still commit
a separate customer action and therefore a separate notification.

Read-only queue overview:

```sql
SELECT state, last_error, COUNT(*) AS count
FROM support_email_outbox
GROUP BY state, last_error;

SELECT id, ticket_id, event, created_at, attempts, last_error, provider_id
FROM support_email_outbox
WHERE state='needs_review'
ORDER BY created_at;
```

Sent records are retained for 30 days. Pending and review records are retained
until handled; deleting the associated ticket/license removes its outbox records.

## Local verification

```sh
node --test services/cloudflare/test/*.test.mjs
node scripts/check-support-email-local.mjs
```

The second command uses the repository-pinned Wrangler/Miniflare runtime and an
isolated local D1 database. All outbound requests are mocked; it never reads
real secrets, sends email, or touches deployed resources. An already-installed
cache of the same Wrangler version can be selected with
`TOKENX_LOCAL_TOOL_CACHE=/absolute/path/to/cache` (the directory containing its
`package.json` and `node_modules`).

## Authorized live flow check and cleanup

`scripts/check-support-email-flow.mjs` is separate from the local mocked check.
It sends nothing without `--send-email`. With explicit test authorization, pass
that flag and either the canonical production origin or the final eight-hex-digit
Version URL. Preview aliases are intentionally not accepted. The script creates
one temporary license, disables it, submits one synthetic Support question, and
logs out. It does not activate a device or call a model.

The script retains `tokenx-support-email-test.json` in the system temporary
directory. This contains identifiers and the unique test label, with no code,
session, or key. Do not run multiple copies concurrently. An existing fixture
blocks another send until it has been inspected and cleaned up.

After `submitted:true`, inspect the event's D1 state and provider receipt, then
confirm delivery in Outlook, including junk mail. A submitted ticket or an
accepted provider receipt alone does not establish inbox delivery. Record any
needed `provider_id` before running:

```sh
node scripts/check-support-email-flow.mjs --cleanup
```

Cleanup verifies the saved ticket owner and unique test label before deleting
only that synthetic license. It cascades to the ticket, messages, sessions and
outbox, including its receipt ID. It does not retract an email, cancel an already
running provider request, or refund the shared attempt budget/provider quota.
If the check stopped partway through, preserve the fixture and use the same
cleanup verification. A failed verification stops without deleting the fixture;
do not remove that file just to bypass the next-send guard.

The standalone `scripts/test-support-email.mjs` is an initial sender test that
contacts Resend directly. It bypasses Support and the D1 budget while still
consuming the provider account's quota, and does not verify the full flow.

## English HTML template

New notifications use `Customer Support · Question`, `Customer Support · Feedback`, or `Customer Support · Reset Time Request`. Type, Customer, Content, Ticket and Time labels are bold in HTML, with blank spacing and a plain-text alternative. Template text is English; customer labels and message text retain their original language. HTML escapes all dynamic values and preserves message newlines without interpreting customer markup. Apply `0010_support_email_format.sql` first: new rows use version 2, while pre-existing rows retain their original payload for idempotent retries.
