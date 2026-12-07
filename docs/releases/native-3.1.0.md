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

Both platform jobs passed in [Actions 47822829507](https://github.com/xjin6/tokenx/actions/runs/47822829507),
from commit `e05cb4c5c24927bf788034f8c7f72a73c4ae38d9` on
`codex/kobashi-3-1-parity`. Their 196-file build-source maps are byte-identical
and every digest was checked against that exact Git commit after download.

| Target | File | Bytes | Unpacked bytes | Validation host |
| --- | --- | ---: | ---: | --- |
| Apple Silicon | `TokenX-macOS-arm64.zip` | 4,192,138 | 9,635,882 | macOS arm64 |
| Windows x64 | `TokenX.exe` | 10,032,128 | 10,032,128 | Windows amd64 |

```text
48bf22c17b3e996329088a3c343c75f8acfeeb3e191eb2f392ae3193adbe456a  TokenX-macOS-arm64.zip
451e9822160bbfd3a9c630fd7854e0f9a744658309204f2e77a832110ec1f4af  TokenX.exe
```

Finished packages, the combined `SHA256SUMS.txt` and `BUILDINFO.json` are in
`dist/3.1.0`. Both jobs ran Go race/vet and the administrator/licensing tests;
the focused Node suite had 249 passes and two device-helper skips. Cocoa
lifecycle and six visual states passed. Windows exercised live native paint,
menu access, quota-paused selection, DPI and lifecycle. The final Windows
download passed its self-test on the user's Windows host as well. The ARM
bundle's launcher/core/helper architectures, mode 755 and complete ad-hoc
signature were verified on macOS, with a successful native runtime self-test.
The downloaded ZIP also passed the existing native updater archive policy.

The official Antigravity CLI passed isolated GenAI and Chat tests, including
four reasoning efforts, text-tool round trips and GenAI tool images/signatures.
An isolated copy of the installed Codex app-server passed logged-in and
logged-out provider, image-MCP and mock-inference checks. The licensed
Antigravity integration used an actual in-memory Worker: 45 Gemini credits,
150 search-helper credits and 45 Chat credits were charged once, while a
revocation cancelled an in-flight stalled stream. These are isolated contract
checks, not real-account paid inference or Desktop composer acceptance.

The full retained JavaScript suite on Windows retained six macOS Grok-launcher
fixture failures (`desktop_not_found`); none is in the new native runtime.

## Visual evidence

The macOS runner's classic scrollbar setting reserves 17 px in the unchanged
HTML reference. The harness keeps all six `reference-classic-*` captures, then
captures a second set with test-only overlay scrollbars so the comparison uses
the native window's no-gutter geometry. `reference-scrollbars.json` records that
normalization; the production HTML was not changed to hide a difference.
With the same 400×622 viewport, synthetic state, animation phase and sRGB color
space, the normalized six-state comparisons have mean absolute channel error
0.709–1.463 / 255, with 97.38–98.67% of pixels within eight levels in every
channel. Connected is 1.447 / 255 and 97.55%. The layout is aligned; this is not
a claim of mathematically identical pixels across native and HTML rasterizers.

The first Windows CI fixture extended below the runner's 768px-high desktop.
The test now uses the same monitor-fitting path as the application before live
pixel capture; exact live-versus-custom pixel assertions remain enabled. The
second full two-platform run passed. A disconnected-state activity bug found
during the comparison was fixed in both native renderers.

The workflow stores build artifacts only; it does not publish an application
update or deploy the service. Existing installed applications were not replaced
or restarted.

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
claim that a production migration or deployment occurred. A focused server/Admin
patch is prepared at `output/antigravity-server-3.1.0.patch`; apply it selectively
to the production source, preserving its Record/limited-admin differences.

The production dashboard was checked read-only and still showed active version
`f8b5d1aa` (the earlier inline-name Admin rollout). Wrangler 4.142.0 is now
available on this Windows machine: a temporary install used the repository's
existing public npm mirror with all lockfile integrity hashes retained. CLI
OAuth reached Cloudflare's explicit authorization page for account/user read,
Worker scripts and D1 write access. That new access was not approved during the
unattended task; the login flow was cancelled cleanly. No production schema,
Worker version, grants, customer rows or signed update feed were changed.

Apple Silicon packages are manual-install ARM packages. The existing
`darwin-universal` signed feed must not be pointed at a thin archive. The current
feed and existing activation/device identities are retained.
