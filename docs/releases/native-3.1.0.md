# TokenX 3.1.0 native parity

The reference is Kobashi 3.1.0 at `be08fc1` (release code `308bba1`), with
`500c27e` as the previous shared-core baseline. Changes are merged into TokenX;
its activation, device identity, quotas, usage ledger, inbox, updater, 128 MiB
lossless recovery and owned configuration migrations remain product-specific.

## Coverage

| Area | Result |
| --- | --- |
| Codex | Existing catalog/probes, Fast, image generation, native auth and configuration restore retained; MCP owner-PID shutdown and semantic ownership migration ported |
| Claude Code / Desktop | Existing effort/window/startup/search behavior retained together with TokenX's stable profile UUID and legacy ownership journal |
| Grok | Existing catalog, numeric context budgets, profile isolation, streaming and TokenX dynamic-port upgrade behavior retained |
| Antigravity | Full current GenAI/Chat gateway, Gemini catalog/effort, managed profile, desktop launch, tool schema/name repair, images/signatures and hosted search ported |
| Native desktop | Both Cocoa and Win32 gain fourth service, menu toggle and icons; Windows repaint, DPI/icon cache and immediate theme updates ported |
| Licensing/Admin | Protocol 3 and migration 0026 add explicit default-off Antigravity grant; older protocol shapes and older Admin edits remain compatible |
| Accounting | Gemini and search-helper requests share TokenX permissions and quotas and are recorded against their actual upstream model |

The TokenX HTML reference retains the original compact shared service card.
Antigravity adds one 46-point row; the viewport becomes 400×622. This intentionally
preserves TokenX's existing visual design rather than replacing it with Kobashi's
separate-card layout. Visual verification uses synthetic states and fixed animation
phase. Native font rasterization must be distinguished from geometry/color parity.

## Verification and packages

Build and validation results will be recorded here after both platform jobs finish.
The workflow builds only the existing user's repository branch and stores artifacts;
it does not publish an application update or deploy the service.

## Server rollout requirement

`services/cloudflare/migrations/0026_antigravity_service.sql` adds the default-off
column; no existing customer gains a new entitlement automatically. The new native
client can negotiate an older server and continues to expose existing grants,
with Antigravity disabled until protocol 3 is available and the administrator
enables it. A saved protocol-3 session does not silently downgrade.

The shared checkout is not the complete production Worker: production includes
Record and limited-administrator extensions. Merge the service/Admin changes into
that production source before deployment; preserve the extensions, bindings and
customer data. Apply migration 0026 before the new server code, then verify both
administrator roles and Record access boundaries. This source/build task does not
claim that a production migration or deployment occurred.

Apple Silicon packages are manual-install ARM packages. The existing
`darwin-universal` signed feed must not be pointed at a thin archive. The current
feed and existing activation/device identities are retained.
