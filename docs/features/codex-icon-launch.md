# Open the official desktop from the Codex icon

Available in 2.4.1 client source for macOS and Windows. The existing Codex tile
becomes a button without adding a visible row, menu, or changing the bridge
switch. Launch feedback uses the icon tooltip, pending feedback and a hidden
accessibility status. Repeated clicks share a pending launch.

## macOS

The launcher discovers the installed official ChatGPT/Codex app by its bundle
identity, then uses `/usr/bin/open --env` without `-n`. It supplies the configured
Codex home, standard native desktop profile, current manual system proxy values
in upper- and lowercase, and loopback bypasses. Per-launch CLI/shared-daemon
overrides are cleared. Native mode also clears stale `OPENAI_API_KEY` and
`OPENAI_BASE_URL` only for this app launch. The launcher does not change global
proxy settings, application resources, native credentials or history files.

If Codex is already running, it is brought forward. Its existing environment is
not replaced, and no restart is performed. After quitting it yourself, the next
icon click opens a fresh process with current network settings. A missing app,
malformed/PAC-only proxy, or existing separate shared backend returns a bounded
public error. An app that has not appeared before the launch deadline is reported
as pending, not falsely reported as opened.

## Windows

The launcher discovers `OpenAI.Codex` Store package applications and supported
standalone desktop paths. It never mistakes the PATH CLI for the desktop. Store
activation uses the registered application identity and normal Windows app
environment. Standalone launches can receive the configured Codex home and
per-launch native-auth cleanup. Existing windows are reused, including minimized
windows. Helper PowerShell processes remain hidden.

Store activation does not inherit the same proxy override mechanism used by
macOS. Windows Remote networking still depends on the actual Windows app/network
configuration. The code has isolated Windows tests; live Windows acceptance and
an EXE build must run on Windows.

## Activation and control boundary

The local action is `POST /api/codex/open` with JSON `{}`. The handler checks
loopback peer, Host, Origin, request type and body size. No app path, shell
command or environment value is accepted from the request.

TokenX must have an activation session, the Codex preference enabled, and a
successfully applied provider configuration. Once configured, a temporary
verification pause does not prevent opening existing history. Opening the
desktop does not grant model access: all license, device, expiry, quota and
credit-reporting checks remain in the inference path. The action never toggles
the bridge, changes accounts, repairs credentials, or stops an application.

Native account mode is the default in the executable, including on another
device without `~/.tokenx/codex-native-auth.json`. An explicit `{"enabled":false}`
in that file retains legacy mode. The official desktop still owns login; users
without a native session sign in there normally. Activation repairs only the
exact old bridge placeholder as described in [native-account migration](native-account-and-switch.md).

## Checks

Regression coverage includes per-app proxy arguments, no global writes, existing
window reuse, repeated pending clicks, launch failures, local endpoint rejection,
unconfigured/disabled/disconnected states, opening during verification pauses,
and preservation of the existing switch/usage/inbox/update controls. Tests use
fake app discovery, processes and activation; they do not start a live bridge or
read production activation credentials.
