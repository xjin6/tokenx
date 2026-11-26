# Admin and three-service permissions — 2026-11-26

Production is deployed at https://auth.tokenx.dns.army/admin.

- Worker version: `9c66a343-9f25-4ff1-b25a-39754318f066`, serving 100% of traffic.
- Previous version: `26aa9370-db01-430b-8a38-482a67c3f8f4`.
- Applied D1 migration: `0024_grok_service.sql`. Existing Codex/Claude grants are preserved; Grok defaults to disabled until an administrator enables it.
- All 11 existing bindings, including administrator roles, upstream sources, session encryption and email credentials, were retained.

## Released behavior

Admin creation and account details support Codex, Claude and Grok permissions, with small service icons. The creation form keeps Services, Usage limit and time/reset controls on one row above the phone layout. Redundant summaries and the empty-service message are hidden; clicking service checkboxes does not leave an outer focus ring.

Service changes retain the activation code, source, quotas and history. Concurrent changes use service revisions. The production content policy permits the embedded Codex icon while keeping script and style sources restricted to the same origin.

## Production source and deployment

This rollout used `/Users/xinjin/Desktop/tokenx/services/cloudflare`, the production server superset containing Record and limited-administrator support. The approved shared Admin changes were merged into its three public files. Do not deploy the generic OneDrive Worker over production without preserving those existing production features.

Wrangler 4.142.0 deployed with `--keep-vars`. The existing Tencent entry already carries the required routes, so no EdgeOne rebuild or installer upload was needed. This release did not package a desktop client; the new client UI and bridges require the updated client build.

## Verification and recovery

- Full production-source Worker suite: 205 passed; two Windows-native checks skipped on macOS.
- Admin and recorder suites: 66 passed. Additional title synchronization checks: 14 passed.
- Public production checks: 27 passed, covering exact HTML/CSS/JS delivery, security headers, administrator roles, service creation/updates, stale-edit rejection and test-record cleanup.
- The original 20 activation-code IDs, code values and non-service settings were preserved. One concurrent versioned service edit through Admin was retained.
- The 7,634,015-byte pre-release D1 export was restored in memory and passed SQLite integrity verification. It and prior deployment metadata are kept privately in `/Users/xinjin/.tokenx-admin/backups/services-rollout-20261126`.

The machine-readable receipt and deployed asset hashes are in `output/production-services-rollout-20261126.json` in both source copies. Cloudflare Worker rollback does not roll back D1 data; the added Grok column is compatible with the preceding Worker version.
