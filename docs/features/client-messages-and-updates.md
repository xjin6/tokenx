# Client messages and updates

Status on 2026-10-22: the Worker, Admin and Tencent entry have been deployed and verified with disposable records. TokenX 2.3.0 for Mac has been built and its bundle signature verified. The hosted Mac update archive passed a full GET, exact-length, SHA256 and ZIP-integrity check. The signed 2.3.0 release is published and the public feed was verified; see [release-2.3.0.md](../releases/release-2.3.0.md) for release details. No real customer message or model inference was sent during deployment verification. Running desktop applications and their real activation/configuration files were not accessed.

## Message flow

Admin Support has a New message action with recipient search, title and body. It creates a normal support thread. Both proactive messages and subsequent administrator replies enter `client_messages` through the same transactional database trigger. The original customer-created ticket titles can be160 characters; outgoing admin titles are capped120. Historic messages are not backfilled.

The client polls every60 seconds while a device activation session exists, including when Codex is paused. Message reads use the existing signed P-256 device session and binding version. Inbox endpoints never issue inference credentials, renew a plan or change time/credit accounting. License/account switches clear cached contents and reject stale responses. Private administrator remarks, GitHub credentials and raw activation codes never enter the client message feed.

Every bound device receives the account's messages and keeps its own read receipts. Fetching the inbox does not mark anything read; opening a specific message does. The existing Support thread read state is separate from notification receipts. Deleted/replaced codes and revoked device bindings lose access. The client retains the secure session only according to its existing activation rules; expired/disabled support access remains available in the website.

Endpoints: signed `POST /v1/inbox`; administrator `GET /admin/api/support/recipients` and `POST /admin/api/support/outbound`. Existing reply routes are reused. New messages are idempotent by requestId. Reads/pagination are bounded and scoped by license/device. Migration0017 creates the delivery/read tables, trigger and release registry. Existing Tencent EdgeOne entry forwards only the explicit new paths.

## Update flow

The client checks at startup, every6 hours and on demand. A separate icon opens installed/offered versions and release notes. Download and Restart and install are explicit actions, followed by a version-bound restart confirmation. The Codex panel stays320×250.

Release metadata is public at `GET /v1/releases/latest`; publication uses authenticated `POST /admin/api/releases`. New releases use monotonically newer numeric versions. Published artifacts and release metadata are immutable. Since 2026-10-29, the latest version may receive a missing platform through a newly signed manifest using the same key identity, original version, timestamp and notes. Every previously published artifact must retain its exact URL, size, hash and format. This supplement cannot remove or replace an artifact, or modify an older release after a newer version exists. A compare-and-swap database update prevents concurrent changes from overwriting one another. The client and server pin the Ed25519 public key in `assets/update-config.json`. The private signing key was generated outside the repo at `~/.tokenx-admin/release-keys/tokenx-release-1.pem`, with restrictive permissions. Never copy this key into a package, OneDrive or chat.

Downloads require HTTPS, a pinned manifest signature, exact byte length and SHA256. Files stream to private temporary storage outside the repository. Mac archives are checked for path traversal, unsupported entry types, symlinks, excess sizes, expected app identity/version and valid code signature. Windows updates verify x64 PE headers as well as the signed hash. A detached helper waits for this app's processes to exit; it does not terminate other apps. It swaps the file/bundle with a retained backup, relaunches, and removes the backup only after the new process reports the expected version. Swap/immediate launch failure triggers rollback; an unconfirmed restart leaves the previous package available for recovery.

Updates preserve activation, device key, preferences and user-owned Codex settings. Development copies, translocated Mac apps and unwritable locations require manual installation. The first supporting client must be installed manually; older clients do not have this updater. Native Windows installation remains a Windows release check. No native installer or built app was executed during this release task.

## Preparing subsequent releases

1. Bump the package version and build/review the matching Mac app and Windows executable. Native Windows build/self-tests run on Windows. Keep the matching public update key in both clients and Worker.
2. Reuse the existing free Tencent EdgeOne Makers project for installer bytes. The licensing database stores only signed release metadata. Keep each static part at most 20 MiB and declare its exact size plus the whole archive's SHA256 in `services/edgeone/src/releases.json`. The fixed `/downloads/<filename>` handler streams the parts as a single file. Use `node scripts/stage-edgeone-release.js --from /absolute/previous-stage` to prepare the complete deployment outside OneDrive; see [the entry deployment instructions](../../services/edgeone/README.md). Every deployment must retain all declared parts.
3. For the Mac updater only, create a ZIP containing exactly TokenX.app:
   `node scripts/prepare-client-release.js --archive-mac /absolute/TokenX.app /local/temp/TokenX-update.zip VERSION`
   This archive is an update payload; normal Mac delivery can remain an app bundle.
4. Prepare a local JSON config with `version`, `keyId: "tokenx-release-1"`, the absolute `privateKeyPath`, `notes`, and `artifacts` keyed by `darwin-universal` and/or `win32-x64`. Each artifact has its local built `file` and hosted HTTPS `url`.
5. Run `node scripts/prepare-client-release.js release-config.json signed-release.json`. This signs metadata only and uploads nothing.
6. With `TOKENX_ADMIN_SECRET` set privately in the current shell, run `node scripts/publish-client-release.js signed-release.json`. The publisher downloads and validates each hosted artifact before publishing, sends the administrator credential only to the configured licensing origin, then checks the public feed. Do not place the administrator credential in shell command history or source.
7. Verify the complete hosted download and hash before publication. Native installation/restart behavior must also be checked on each platform before claiming an end-to-end installation test. No mainland-wide reachability guarantee is inferred from one successful connection.

The existing free-plan request/D1 quotas also cover inbox polls and release checks. Installer hosting reuses the existing EdgeOne Makers project; no billing, paid storage or new service has been enabled. Platform free-plan storage and traffic limits still apply.

## Local review and verification

`node scripts/build-communications-review.js` generates `output/preview/tokenx-communications-review.html`. It uses production Support/client handlers with in-memory transport: messages stay local and downloads/restarts are simulated. Send to Jamie or Alex to verify recipient separation; the client icons show messages and update states.

The isolated runtime check is `node scripts/check-client-communications-local.mjs` (or provide the existing TOKENX_LOCAL_TOOL_CACHE). It uses actual workerd/D1, the Tencent relay and desktop classes, ephemeral signing/device keys and mocked installer bytes. Six checks cover account targeting, independent device receipts, Support reply delivery, revocation, signed publication/download, and rejected tampering. No app execution, real secret or external inference is involved. Unit tests separately cover local origin/Host protection, install confirmation, download corruption, archive attacks, state races, and release publication sequencing.

Release regression validation: **508 tests passed**, 9 Windows-specific checks skipped on macOS; all 6 isolated real-runtime communications checks passed. Independent review found the existing 160-character Support title compatibility issue, which was fixed and regression-tested. Browser checks covered proactive send, recipient separation, explicit read acknowledgement, download/progress/restart confirmation, simulated completion, centered client dialogs and 420px mobile containment. The Mac 2.3.0 bundle passed signature, asset and branding checks without being launched.

Production verification passed at both the Worker authority and `https://auth.tokenx.dns.army`: authenticated access boundaries, disposable credit-limited activation, targeted Support delivery, device read acknowledgement, credit telemetry and Admin history, followed by cleanup. All 18 existing activation records matched the pre-release baseline. Reports are `output/release-2.3.0-authority-verification.json` and `output/release-2.3.0-entry-verification.json`. Native installer execution was not performed; the completed hosted-download and signed-feed checks are recorded separately in the release note.
