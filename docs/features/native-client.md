# Native TokenX client

## December 17, 2026 — [TokenX 3.2.6](https://github.com/xjin6/tokenx/releases/tag/v3.2.6)

Windows 10 now uses static status dots and immediate control feedback.
Signed heartbeats restore running time allowances before inference.
Codex can retry a confirmed upload timeout on a fresh connection. See
[upload recovery](payload-size-recovery.md) for the retry conditions.
The [native workflow](https://github.com/xjin6/tokenx/actions/runs/50010787848)
passed on Windows x64 and Apple Silicon, including the paired build check.
The Windows 10 display still needs confirmation on the affected machines.

## December 17, 2026 — [TokenX 3.2.5](https://github.com/xjin6/tokenx/releases/tag/v3.2.5)

TokenX incorporates the final Kobashi 3.2.5 behavior at `bcb7bf8`, including the
Codex settings rollback in 3.2.3. The license service continues to use protocol 4.
The client retains its five service grants, shared quotas, device identity,
inbox and signed updater. A stored service preference does not grant access.

Each service can prepare, cancel, retry or recover independently. The account
catalog coalesces concurrent requests, and each caller checks its own grant.
A temporary renewal error no longer replaces the warm catalog or resets
healthy services. A pending sign-out prevents automatic reuse of a saved
session if cleanup of the secure store failed.

Windows 10 refreshes compare visible state, update only changed usage fields
and redraw active dots independently of the static dashboard. Device-helper
calls use redirected UTF-8 pipes without a console. A missing helper cache may
be restored from the verified embedded copy. A locked, denied or corrupted
store does not create a replacement identity.

Only a refused TCP connection to a local, unauthenticated user proxy permits a
single new direct TLS connection before application data is sent. A PAC
decision, machine proxy, HTTP rejection or TLS failure cannot trigger this
fallback. See [request-body recovery](payload-size-recovery.md) for HTTP 408.

The two WorkBuddy editions can update independently. Installation identity,
the active runtime, model-file structure and declared restrictions determine
compatibility. Upgrades are rechecked while locked and before launch. The
Claude and Antigravity gateways now cover additional model and search routes,
including GenAI v1. Converted streams retain split tool names and trailing
usage. Repeated PDFs can reuse a render within a request, subject to the
same aggregate limits. The optional `TOKENX_TIMINGS=1` instrumentation
reports local timing distributions without recording prompts or credentials.

Local build output defaults to `dist/<version>/`. The Windows ZIP contains
one `TokenX.exe`, also retained separately for the existing updater. The
Windows-native job compiles the C# component and exercises DPAPI and WinRT.
The published Windows build passed the native Windows runner's checks,
including WinRT PDF processing. The affected Windows 10 display, its TPM
and local system policy still need testing on that hardware.

## December 14, 2026 — 3.1.3 baseline

The 3.1.3 working copy included the 3.1.2 and 3.1.3 changes from Kobashi through
`51af0bf`. At that time the published release was [3.1.1](../releases/native-3.1.1.md).
The five service permissions and protocol 4 are unchanged. Updating this source
does not install a client, change account permissions or publish a feed.

| Service | Current behavior |
| --- | --- |
| Codex | Keeps native sign-in, Fast, image generation and existing 413 recovery. Catalog refreshes coalesce brief outages within an account generation. A canceled waiter can leave independently. |
| Claude | Code and Desktop preserve PDF and image tool results, including parallel reads. Externally selected Desktop profiles are left in place. |
| Grok | macOS prioritizes the native app, then checks Grok Build 3.33.38. Windows verifies the Grok Build executable and product branding. Each managed profile is separate from personal Cursor data. |
| Antigravity | Its GenAI route handles PDFs from the composer and read tools. Standalone Gemini CLI 0.73.0 uses the same service grant and supports cited web search. It needs its own CLI settings and does not add a dashboard row. |
| WorkBuddy | Domestic and international editions share a toggle and model aliases, with separate personal profiles and transactional updates. The 5.12.3 discovery constraint was removed in 3.2.5. |

Messages and Responses can keep native inline documents. Vision-only Chat
routes use the system PDF decoder with a 16 MiB per-file limit, 24 MiB total
source bytes, 12 pages and 16 MiB total page images per request. Per-page
limits are 4 MiB and 1600 pixels on the long edge. A model's tighter limits
take precedence. The adapter does not open arbitrary file paths or remote
URLs. A client that sends only a placeholder cannot supply the original PDF.
Use the default GenAI route for Antigravity PDF tool results.

For visual Chat calls, the native Mac decoder is built from `native/macos/pdf_renderer.swift`. It
belongs at `Contents/Helpers/tokenx-pdf` with the same architectures as the
launcher, including both slices for the Universal updater. Windows uses
Windows.Data.Pdf through the embedded script in `internal/pdfinput`.
The build verifier exercises the two-page fixture on a matching host.

The compact 400×550 panel keeps the shared quota and expiration area, inbox,
updates and disconnect button. Each row reports launch and toggle failures.
The launcher requires a current grant, active toggle and usable allowance.
The [connected-state image](../../assets/tokenx-client.png) uses synthetic data.

Validation on this Mac included real Core Graphics page rendering, isolated
Cocoa checks, the signed Grok Build configuration parser and the native Codex
provider with temporary settings. An isolated official Gemini CLI 0.73.0
also completed a two-page read and cited search with a local mock upstream.
Local Windows x64 checks cover compilation and vet. The Windows Actions job
compiles the device helper from source and runs native tests. Its downloadable
artifacts are separate from GitHub Releases and the in-app update feed.
Earlier evidence below describes previous releases.

## December 7 follow-up: packaged on native platforms

- Windows Antigravity was missing from the launch-control service-name map,
  causing an extra 0.49 alpha even when granted. Its PNG is byte-identical to
  Kobashi. The map now preserves original artwork alpha for granted active and
  paused states; denied services remain dim/disabled. Native dark/light pixel
  regressions reproduce the old bug and verify the fix. Cocoa already uses the
  correct generic mapping.
- Native Codex Responses now recovers explicit image-count/payload refusals with
  bounded gzip and request-only older-image omission. Current attachments and
  saved transcripts remain intact. This is not semantic image summarization;
  see [payload recovery](payload-size-recovery.md) for boundaries and tests.
- Native device-helper calls are queued in-process and only the new, explicit
  `device_store_busy` classification retries at 100/300/900 ms, at most four
  attempts sharing the existing 20-second deadline. Windows distinguishes
  transient TPM/CNG/mutex conditions from access denial, corruption and lockout;
  macOS distinguishes temporary securityd unavailability and preserves signing
  errors. Truly locked/missing/unknown failures remain blocked. Identity and
  activation session are preserved; unlocking allows the original session to
  recover. UI messages distinguish busy from locked without suggesting rebinding.
- C# policy and synthetic helper/preflight tests pass without touching live
  device storage. Mac helper execution still requires a Mac. Windows embedded
  helper bytes and cross-build source/provenance hashes remain deliberately
  pinned for old cross-build reuse, while the finished Windows package compiled
  the current C# helper natively and the Mac package compiled the current Swift
  helper. Both helper markers and all 201 source digests were verified after
  download. No installed app was restarted; `dist/3.1.0` now contains the new
  Windows x64 and Apple Silicon packages under their existing filenames.

## Original native migration

The 3.0.0 source uses the shared Go bridge from Kobashi 3.0.0 (`500c27e`, release ledger `d323696`), a Cocoa/Swift macOS interface and a Win32/Go Windows interface. TokenX authentication, service permissions, quotas, telemetry, inbox and signed updates remain TokenX-specific. The existing Worker, D1 schema, Tencent relay and activation-code protocols are unchanged by this migration.

**Source/build status:** the later December 7 Claude/Grok upgrade audit added
source fixes after the candidate builds recorded below. Those candidate ZIPs/EXE
do not include the audit fixes and must be rebuilt before distribution. The audit
did not publish or repackage them.

The audit preserves TokenX's installed Claude Desktop profile UUID and CLI
ownership journal, dynamic-port migration, custom `CLAUDE_CONFIG_DIR`, stable
local gateway key, and matching-fields-only restore. It also recognizes old
TokenX Grok dynamic ports under the full existing ownership checks, and derives
a stable Grok revision when v2 preferences omit that field. These are TokenX
upgrade differences; the latest Kobashi effort/window/startup corrections were
already included. Actual retained-JavaScript fixtures verify upgrade to native
and restoration without touching installed application settings.

## Runtime and source layout

- `cmd/tokenx`: native executable, local control authentication, helper discovery, image MCP mode and isolated-home options.
- `internal/bridge`: the five service bridges, Gemini CLI adapter, authorization and response accounting hooks. The production executable always constructs a licensing client; the shared bridge's direct-account behavior exists only in isolated reference fixtures.
- `internal/bridge/payload*.go` and `history_images.go`: TokenX-specific bounded payload recovery, identity/gzip 128 MiB input bounds and private diagnostic metadata. One gzip and one older-image retry share their budgets across authentication/compatibility retries. Isolated Worker tests prove failed refusals are not charged, access is rechecked and the successful reply is charged once.
- `internal/license`: existing secure device helper, activation/renewal, monotonic leases, shared time and credit quotas, service checks and durable reporting.
- `internal/communications`: existing signed inbox and Ed25519 update-feed contract, bounded downloads, hash/archive/native binary validation and recoverable install.
- `native/macos/main.swift`: Cocoa dashboard, menu bar, Dock/window lifecycle, notifications and updates.
- `internal/desktop`: Windows native dashboard, DPI sizing, tray and interaction; shared visual geometry assertions.
- `cmd/build`: staged Go/Swift/native-resource builds outside the synced checkout.

The old JavaScript and `assets/ui.html` remain the behavioral/visual reference and support the unchanged backend's development workflow. They are not shipped in the native client. Go 1.26 and Xcode command-line tools are required for macOS builds. Native macOS requires macOS 12 or later; Windows targets Windows 10/11 x64.

## Local commands

```sh
go test -race ./...
go vet ./...
npm run test:legacy
go run ./cmd/build -test-mac
go run ./cmd/build -target darwin
go run ./cmd/build -target windows
```

The default macOS build targets Apple Silicon. Use `-arch amd64` for a separate Intel archive. An explicit `-target darwin -arch universal` creates the existing `TokenX.zip` shape for compatibility with the current `darwin-universal` signed update feed. This compatibility option does not change or publish that feed.

Use `--home <temporary-directory> --port-offset <unused-offset> --no-startup-registration --no-open` for isolated runtime checks. An isolated home uses a test device namespace and isolated configuration/environment; it must never impersonate a production device. Do not stop or replace a running TokenX/Kobashi to validate a build.

## Upgrade and verification boundaries

Activation codes remain valid. Secure helper namespaces, device keys, service endpoint, release public key, saved bridge preferences and durable AI-usage batch IDs are preserved. No server migration is needed. A source change invalidates model caches and active response contexts. Only the server's granted services can be enabled; finite usage must have a valid lease. Credit exhaustion blocks new requests while admitted requests finish and report their cost.

The protocol tests run the existing Worker with an in-memory SQLite binding and mocked GitHub, including activation, renewal, shared time, credits, preserved device identity and revocation. They do not consume production accounts or model credits. UI checks use synthetic states and isolated Cocoa processes. Windows cross-compilation and PE checks are recorded separately from execution on a Windows machine.

The 3.1.3 packages were built separately from the published 3.1.1 update feed.

## Local build validation, 2026-12-07

The final platform candidates were built from the frozen source after the 413
recovery and archive compatibility checks. Their destination is the desktop
`TokenX-native-review` folder, outside OneDrive. Native Mac ZIPs use a plain
archive containing only `TokenX.app/`; no AppleDouble `__MACOSX` entries are
included, so both existing and native updater archive validators can read them.

| Target | File | Download bytes | Unpacked bytes | Execution validation |
| --- | --- | ---: | ---: | --- |
| Apple Silicon | `TokenX-macOS-arm64.zip` | 4,052,288 | 9,368,420 | Native Go `--self-test` passed |
| Intel Mac | `TokenX-macOS-x64.zip` | 4,438,510 | 10,044,752 | Cross-built; Mach-O, extraction and signature validated |
| Windows x64 | `TokenX.exe` | 9,554,432 | 9,554,432 | Cross-built; PE GUI, architecture, resources and Go metadata validated |
| Mac Universal (current update feed) | `TokenX.zip` | 8,218,193 | 19,150,900 | arm64 executed; Intel static; both old and native installer bundle validators passed |

The Windows 2.5.0 reference was 58,254,749 bytes; the native EXE is about 83.6%
smaller. Thin Mac packages are manual installation candidates. The current
`darwin-universal` update-feed contract requires the additional Universal package
with both core architectures; a thin archive must not be published under that key.

```text
7678474bbbbed510e829d3f7e6e1576e9e65d114d53897778381dedb271a22a7  TokenX-macOS-arm64.zip
1e91f5a36cd1d3f099675f0d75d20cc6dd82de60eb30cb2b70470e95cf7486f1  TokenX-macOS-x64.zip
2b6d9958798c6e98171accabb36133cf2bcd6560559f717159f3db2f214f98e3  TokenX.exe
90be63dc9eaaf46f21cbdee913118456d563ff5a5974b2c1d4915b65c94b70d6  TokenX.zip
```

Final verification passed: all Go packages with `-race`, `go vet`, the retained
JavaScript/Worker suite (906 passed, 17 platform/environment skips, zero failures),
36 isolated Cocoa assertions and six native/reference visual states. The real
old JavaScript updater accepted the Universal bundle's `app.tokenx.desktop`
identity, version 3.0.0, both runtime files, secure helper, modes and complete
ad-hoc signature. The native updater's equivalent bundle verifier passed too.
Windows version/resources and native Go metadata were verified statically.

`output/last-native-*-build.json` records exact source hashes and per-architecture
execution flags. The Windows artifact is cross-compiled and is not executed on
Windows; Intel is statically verified, not executed on an Intel host. Native
connected, idle, paused, credit, unavailable and activation-error screenshots
accompany the local packages under `UI/`. No running installed app is replaced.
