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
| Licensing/Admin | Protocol 3 and migration 0027 add explicit default-off Antigravity grant; older protocol shapes and older Admin edits remain compatible |
| Accounting | Gemini and search-helper requests share TokenX permissions and quotas and are recorded against their actual upstream model |

The TokenX HTML reference retains the original compact shared service card.
Antigravity adds one 46-point row; the viewport becomes 400×622. This intentionally
preserves TokenX's existing visual design rather than replacing it with Kobashi's
separate-card layout. Visual verification uses synthetic states and fixed animation
phase. Native font rasterization must be distinguished from geometry/color parity.

## Verification and packages

The current packages passed in [Actions 47840549127](https://github.com/xjin6/tokenx/actions/runs/47840549127),
from commit `0cf71b1f0bb7404fc32b8f06ac76dc6c4a43b31d` on `main`.
Their 201-file build-source maps are byte-identical
and every digest was checked against that exact Git commit after download.

| Target | File | Bytes | Unpacked bytes | Validation host |
| --- | --- | ---: | ---: | --- |
| Apple Silicon | `TokenX-macOS-arm64.zip` | 4,205,962 | 9,668,874 | macOS arm64 |
| Windows x64 | `TokenX.exe` | 10,057,216 | 10,057,216 | Windows amd64 |

```text
fc1226b7fedc0b177994f894366a32786b0ea7228813374b6c59fb5dd2e08696  TokenX-macOS-arm64.zip
7dc28dcd065b439b05293c5d0280f5d1a88c4f0df8cc27b6a46fc6e44d63f1b9  TokenX.exe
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

This follow-up package set also includes the Windows Antigravity brightness fix,
bounded historical-image recovery and secure-store contention recovery. Both
native helpers contain the new busy classification. The Windows package was
replaced at its original filename while old processes continued from a temporary
retired image outside `dist`; that locked image can be deleted after those
processes exit. No running application was stopped, and no previous release
package is retained as a distributable backup.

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

## Production rollout — 2026-12-07

The approved rollout is live at https://auth.tokenx.dns.army/admin:

- New Worker version: `c1ff094a-939e-4865-921a-4644f0231221`, 100% traffic.
- Previous/rollback version: `f8b5d1aa-43e9-43af-b7d6-90bf1f36ff14`.
- Applied migration: `0027_antigravity_service.sql`. Production already used
  0026 for source-credit reconciliation, so the initially proposed generic 0026
  Antigravity file was renamed without changing its SQL.
- All 11 bindings, asset policy, observability and other operational settings
  were retained. No rollback was needed.

The current production Worker was downloaded through the approved Cloudflare
API and merged selectively. Thirteen complete modules remained byte-identical,
including Record, limited-admin enforcement dependencies, source-credit
reconciliation, actual source allocation, quotas, inbox and signed releases.
The reviewed four changed sections add only protocol 3, the fourth permission,
issuance/replacement fields and Google pricing. The candidate passed 2,297 local
semantic comparisons against the reviewed source.

Production-specific regression validation ran the final deployment module with
the actual production schema definitions and synthetic rows: 171 tests, 169
passed, two native helper skips, zero failures. This covered both administrator
roles, signed/encrypted Record ingestion and export, old/new protocol shapes,
Antigravity-only grants, stale edits, and allocation/refund accounting.

The three Admin resources were patched from their actual live versions.
Reversing the approved patch restored every original byte. They are served by
a small `tokenx-admin-assets.js` module at the original asset-fetch point;
`keep_assets: true` retains the entire previous ASSETS collection and other
static routes. The original URL/method gates and security-header handling remain
in force. This makes the code and three changed resources roll back together.

After deployment, 63 live checks passed at both the Worker authority and the
Tencent entry. The three resource hashes match exactly, health is configured,
unauthenticated Admin remains 401, full-admin Record access works, v1/v2/v3
activation shapes are correct, Gemini and search-helper preflights accept an
Antigravity-only grant, and revocation immediately rejects its existing signed
session. No paid inference or fabricated usage was submitted; the disposable
test code and its temporary device bindings were removed. The 19 original
licenses retained all codes, names, source assignments, device bindings, existing
permissions, expiry and quotas. Antigravity remains off on existing licenses
until the administrator explicitly enables it.

The 4,134,251-byte pre-release database export was restored in memory and passed
SQLite integrity checking. It, original modules/settings, the reviewed candidate
and detailed proofs remain in a private local staging directory outside OneDrive.
No secret or customer-record export is committed to this repository.

The shared generic server source still does not contain every production-only
extension. Before a future normal Mac/Windows deployment, merge the Antigravity
changes into that complete production source, including the three Admin assets;
do not overwrite this deployed version with a generic Worker or an older
production checkout. The machine-readable public receipt is
`output/production-antigravity-release-20261207.json`.

Apple Silicon packages are manual-install ARM packages. The existing
`darwin-universal` signed feed must not be pointed at a thin archive. The current
feed and existing activation/device identities are retained.
