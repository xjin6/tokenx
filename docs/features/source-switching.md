# Changing an existing activation code's source

Released on 2026-10-28 in Worker version `8ce8c4aa-7b75-4c65-80d4-1799496fda10`.

Open a user's Time or AI credits history in Admin Center. The source dropdown sits immediately before the Time / AI credits tabs. Its compact trigger shows the current A/B label; the menu shows full source names and marks the current selection. Selecting another available source validates and saves the association automatically. Unavailable sources and replaced activation codes cannot be selected for a change.

The activation code, device identities and allowance, expiration, manual enabled/disabled state, time and credit limits, and recorded usage are preserved. Source card assignment counts and the user-list source badge refresh after a successful save. Disabled and expired codes may be prepared with another source without being enabled or extended.

New activations use the selected source. Existing device sessions remain valid and receive the selected source's Copilot credential on their next authorization refresh. To obtain it sooner, disconnect TokenX and connect again with the same activation code. A source change does not force-close a running model request; previously issued credentials remain subject to their existing authorization lease and provider expiry. No client rebuild or database migration is required.

## Service contract

The operation uses the existing authenticated `POST /admin/api/licenses` endpoint, so the Tencent relay does not need a new route or deployment:

```json
{
  "action": "set-source",
  "id": "<license UUID>",
  "sourceId": "source-2",
  "expectedSourceId": "default"
}
```

The service verifies the destination with the existing source credential guard and its bounded validation cache. It changes only `licenses.source_id`, with a compare-and-set condition on the previous source and binding version, and atomically records a `set-source` administrator event. A repeated acknowledgement request targeting the already selected source succeeds without another assignment or audit write. A conflicting selection returns `source_assignment_changed` and never overwrites the winner.

In-flight authorization checks recheck the source before returning a credential. A source change observed during an old-source exchange produces retryable `source_switch_pending` rather than issuing that old credential or permanently invalidating the device session. Late signed usage reports remain associated with the same license and can still be settled and deduplicated.

## Verification and deployment

- Full local suite: 551 tests, 547 passed, 4 skipped, no failures.
- Ten backend checks also passed against the exact staged module graph, including preserved history and quotas, invalid destinations, concurrent changes, and old-source authorization races.
- Browser checks covered desktop and 375-pixel layouts, current selection, unavailable options, successful save, and failure preserving the previous selection. Keyboard navigation and stale-dialog responses are covered by tests.
- Production validation through `https://auth.tokenx.dns.army` switched a disposable code A→B→A. The code, device binding, expiration, 600-credit assignment and recorded credit history stayed intact. Its existing device session renewed successfully, and the received credential changed. Idempotent retries and stale-selection rejection were verified.
- All 17 pre-existing activation records matched their pre-deployment identity, source and policy snapshots. The disposable test code was removed; no inference request was made.
- The original Tencent domain serves the exact updated HTML, JavaScript and CSS. Source A and B Secrets, database binding, runtime settings and other bindings were preserved.

The npm registry dependency download was unavailable during release, so deployment used Cloudflare's documented [direct upload API](https://developers.cloudflare.com/workers/static-assets/direct-upload/). The staged ES-module graph contains equivalent JavaScript exports for the two static JSON imports. Platform compilation and the staged behavioral tests passed before production promotion. No TLS verification was disabled.

Receipts and verification evidence are under `output/source-switch-upload-20261028.json`, `output/source-switch-live-20261028.json`, `output/source-assignment-tests-20261028.log`, and `output/source-switch-preview-20261028.jpg`. The previous production version was `8497c7b4-0797-4a9e-adb6-4db929423618`.
