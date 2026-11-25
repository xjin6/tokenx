# Native account support and stable switch state

Native account support and stable switch state were introduced in 2.4.0. Version
2.4.2 makes native authentication the installation default and migrates the exact
old placeholder file. No hosted service deployment or update publication is
included in this change.

## Account and model routing

Native ChatGPT authentication is the default when the local preference file is
absent. `~/.tokenx/codex-native-auth.json` accepts `{"enabled":false}` as an
explicit legacy API-key override, or `{"enabled":true}` to retain native mode.
Invalid JSON or a non-boolean value fails before configuration writes. Native mode sets
`requires_openai_auth=true` and removes primary placeholder credentials for
`tokenx` and retained TokenX-owned compatibility providers. Provider collision
and ownership rules continue to protect unrelated user configurations.

On upgrade, TokenX recognizes only the exact one-field
`{"OPENAI_API_KEY":"PROXY_MANAGED"}` auth file written by older bridge releases.
It restores a structurally valid native ChatGPT backup with nonempty access, ID
and refresh tokens and no competing API key. Otherwise it removes only that
placeholder to let the official desktop sign in. The backup remains available
for recovery. Current native, unrelated, mixed or malformed authentication is
left alone. A missing auth file stays missing, preserving an intentional logout.
Migration runs after the current activation, configuration generation and enabled
state have been checked; no account access is granted by the migration itself.

TokenX does not modify the native credential store or account environment in the
user's login session. Exiting or disabling the bridge restores its prior model-provider
configuration while preserving later user edits. Native account login and
history remain intact. The same native Codex home is used; no chat copy is made.

Native account bearer/account headers may reach the local gateway. TokenX
constructs its upstream headers from the existing authorized provider token;
incoming ChatGPT Authorization and account-ID headers are not forwarded to
Copilot. All TokenX license, device-proof, expiration, quota and credit-reporting
checks remain authoritative. A free-plan local fixture proves routing and
account recognition, not a real account's cloud Remote entitlement.

## Requested state versus effective access

The previous UI rendered its checkbox from `codexEnabled && verified`, which
made the switch move off/on during verification changes even when the saved
preference remained true. It also disabled the control while verification was
unavailable, preventing the user from turning the bridge off.

The checkbox now follows only `codexEnabled`. The status text, activity dot,
usage card and animation follow effective verified access. An enabled but
unverified client remains visibly enabled and shows `Verification paused` with
a safe explanatory tooltip. Quota exhaustion remains distinct. No interface
rows, menus, or new controls are added.

The UI sends the desired boolean state through `POST /api/codex/enabled`, blocks
duplicate clicks, reuses in-flight status requests, and rejects responses from
before the latest user action. The backend serializes requests, coalesces
repeated desired states, and binds queued actions to the activation that
submitted them. Old queued actions cannot modify a newly activated account.
The compatibility `/api/toggle-codex` endpoint uses the same queue and local
origin protection. Disabling stops local requests and restores configuration
without waiting for a potentially slow usage-report network response.

Verification pauses are not suppressed. The transport's known timeout code is
retained for diagnostics, while raw network errors remain private. Existing
server-derived deadlines and retry limits are unchanged. A public health check
was successful during development; no affected production activation was used
to establish why its historical verification pauses occurred.

## Network and packaging boundaries

No global HTTP/HTTPS/ALL_PROXY variables, new app menus, desktop replacements,
or official ChatGPT application patches are installed. Starting with 2.4.1,
the existing Codex icon can launch the native desktop. On macOS that launch
receives the current system proxy parameters only for its process tree; Windows
uses its platform-specific desktop activation. See [icon launch](codex-icon-launch.md).

macOS builds stage only allowlisted client inputs outside OneDrive, and publish
one verified `TokenX_Mac.zip` plus its checksum. Extraction checks cover all four
executables' 755 modes, expected architectures and the complete app signature.
This avoids repeatedly uploading an unpacked app and source-stamping versions.

## Validation

Tests cover repeated verification transitions, disabling while paused, duplicate
clicks, stale polling, queued activation changes, setup rollback, native alias
authentication, restored provider ownership, upstream credential separation,
and unchanged quota/revocation checks. Clean-install and upgrade tests cover the
missing preference, native backup restoration, absent or unusable backups,
intentional logout, account refresh, and cancellation before migration. Native tests use disposable homes and
fake credentials only. Real installed-client Remote behavior still needs the
owner's activation and normal app restart; the running bridge is never stopped
as part of automated checks.
