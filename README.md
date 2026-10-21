# TokenX

Unlimited tokens. The latest OpenAI models. All in Codex.

TokenX is a local bridge that connects OpenAI Codex to the models available through your GitHub Copilot subscription. Paste a TokenX activation code to connect, then enable the Codex bridge. Activation and renewal use the Cloudflare licensing service; GitHub device authorization and direct GitHub-token login are removed.

## Current interface

- TokenX wordmark with a compact, sweeping X; the standalone X is the app and Dock icon.
- A fixed dark interface with the original blue/purple gradient; no light mode or theme switch.
- An activation-code-only login form, device binding, and periodic authorization renewal.
- One centered Codex card with an Active/Paused toggle; Connect and Disconnect share the same button position just below the main content.
- The admin console reports cumulative enabled connection time with readable hours/minutes and a last-seen timestamp. The updated client reports roughly every five minutes; this is connection duration, not model token usage.
- Version 2.2.0 adds today's usage, administrator-configured daily time limits and a Beijing-time reset. Limited activations use short server-authorized intervals, pause when exhausted and resume after reset; unlimited activations keep the existing reporting cadence. Device-bound activation remains connected while daily access is paused.
- No account identity, credit panel, creator attribution, version or date in the main window.

## Runtime

- `18921`: Codex API proxy.
- `18922`: local interface and control API.
- Verified model catalog refreshed when a Codex client starts, with per-model context defaults and native Ultra support.
- Token refresh and streaming Responses compatibility handling.
- Automatic Codex configuration injection and restoration, preserving user settings.
- Device credentials use macOS Secure Enclave/Keychain or Windows CNG (TPM when available, otherwise a non-exportable software key). Sensitive sessions use Keychain on macOS and per-user DPAPI encryption on Windows. Non-sensitive preferences live in `~/.tokenx/session.json`; credentials from other applications are not imported. Codex uses the `tokenx` provider identifier and the display name TokenX. Older TokenX-managed provider configurations migrate by their ownership signature, preserving unrelated user settings. The verified catalog and capability cache live under `~/.tokenx/`; exact bridge-managed old catalog paths are migrated without replacing user-owned catalogs.

The macOS application uses a native WebKit window. Closing the window keeps the bridge running; its Dock icon restores the same window. Cmd-Q or the application menu quits the app and restores the client configuration. Windows uses a browser app window.

New models must complete a bounded streaming tool-call check before appearing in the picker. Ultra requires exact native Codex metadata and support for that model's underlying API reasoning effort. Repeated model-list reads and conversation turns reuse the startup snapshot; the local process watcher never contacts a model. Checks use real API requests and consume some usage. Optional request parameters are adapted only from advertised capabilities or explicit validation errors, with bounded retries and no silent model substitution. See [model compatibility and upgrade notes](docs/codex-model-sync-2.1.8.md).

Fully quit and reopen Codex after the verified catalog is prepared. A running native picker reads catalog changes on its next full launch; TokenX does not restart the client or interrupt a live turn.

## Licensing service

The service is deployed on Workers Free with D1. See [the operator guide](docs/cloudflare-operations.md) for the management URL, initial upstream Secret setup, tests and current limitations. Windows and macOS use the same activation codes and device-proof protocol. A code already bound on one platform cannot activate a different device; use the administrator's Replace action to issue a new code when changing devices.

The public entry is now `https://auth.tokenx.dns.army`, using a free dynv6 subdomain and an EdgeOne Makers relay. The original Cloudflare Worker and D1 remain the authority for every license. The source now uses the new entry and migrates trusted former-entry sessions only after successful device proof. Existing distributed binaries still use their embedded old address until explicitly rebuilt and installed. Mainland China Telecom, Unicom and Mobile probes passed on 2026-10-01; see [deployment notes](edgeone/README.md).

## Source layout

- `index.js`: authentication, session lifecycle, network routing, Codex proxy and UI server.
- `lib/`: device identity, license client, Codex configuration, model catalog and streaming event normalization.
- `cloudflare/`: Worker, D1 migrations, administrator interface and service tests.
- `macos/device-key.swift`: native device credentials and secure session storage.
- `windows/device-key.cs`: native CNG device keys and DPAPI session storage; no additional .NET runtime installation is needed on Windows 10/11.
- `assets/ui.html`: interface and theme behavior.
- `assets/tokenx-wordmark.svg`: full wordmark; `assets/tokenx.svg`: standalone X.
- `assets/tokenx-icon.icns`: macOS Dock/app icon; `assets/tokenx-icon.ico`: Windows icon.
- `macos/main.swift`: native window and application lifecycle.

## Development checks

Run `npm test` for Node.js regression tests. Runtime tests use disposable client files and mocked network/process operations; they never bind the live bridge ports or read real credentials.

On Windows or macOS, run `npm run build:device` and `npm run test:device` for native credential checks. They create and delete only random `test-*` identities. Windows checks include TPM/CNG signatures, rejected private-key export, and DPAPI tamper detection. With the Windows helper built, `npm test` also runs real native device proofs against an in-memory Worker for issuance, activation, renewal, usage, copied-session rejection, disable, and replacement.

On macOS, `npm run test:mac` checks the native window lifecycle with a disposable child process. `npm run test:mac:smoke` opens an isolated test application for manually checking Dock, hide, minimize and quit behavior. Never stop a running TokenX or Kobashi instance from a test.

To regenerate icon assets without packaging the application, run `python3 scripts/generate-icons.py` on macOS. It requires Pillow, Node.js with the installed Cloudflare development dependencies (Sharp), and the system `iconutil` utility.

## Packaging when ready

The repository was slimmed on 2026-10-01 from about 923 MB to 108 MB. Build tools now install automatically under the machine's system temp directory, in `tokenx-tool-dependencies/`, rather than creating `node_modules` in this repository. Do not run a separate `npm ci` in the OneDrive checkout. Lockfiles remain in the repository; tool versions, platform, architecture and Node ABI determine each local cache. The cache is reused and automatically reinstalled if removed by the OS. Windows build staging also uses the system temporary directory and is removed after successful publication.

`npm run build:mac` automatically prepares tools and produces only `dist/TokenX.app`. Run `npm run build:win` on Windows to automatically prepare tools and produce a single `dist/tokenx.exe` with its native device helper embedded, plus `dist/TokenX_Windows.zip` containing only that executable as `TokenX.exe`. The EXE and existing distribution ZIP are updated together to prevent sharing a stale version. Windows builds use Node.js and the system .NET Framework compiler; end users need neither Node.js nor build tools. Version metadata comes from `package.json` and is omitted from the main interface. Build verification and hashes are kept under `output/`, outside the distributable directory.

To prepare tools without building, use `npm run tools:prepare` or `npm --prefix cloudflare run tools:prepare`. Use `tools:path` to print their cache location. Cloudflare commands such as `npm --prefix cloudflare run dev` and `npm --prefix cloudflare run deploy` automatically use the same local tool cache. First installation needs network access; repeated use does not reinstall unchanged tools. `TOKENX_DEPENDENCY_ROOT` can select another local directory outside OneDrive. These scripts do not change the user's global npm configuration.

On Windows, launch only `tokenx.exe` and enter a code from the existing administrator console. You do not need to run or distribute `tokenx-device-key.exe`: TokenX prepares its embedded native helper in a per-user local cache automatically, checks the cached copy against its embedded SHA-256 hash, and invokes it when needed. Upgrades reuse the current Windows user's device key and session. The executable supports Windows 10/11 x64 and has no Authenticode publisher signature. The packaged `--self-test` verifies a lone executable, embedded-helper extraction, device signatures, and encrypted-session round trips using an isolated cache and a disposable `test-*` identity. It never opens the app, reads production credentials, or modifies Codex configuration.

The Windows 2.2.0 review covered daily usage with real TPM signatures, pause/restart/reset, loss of authorization responses, configuration rollback and native Codex access without an inherited API key. See [the Windows 2.2.0 review and release record](docs/windows-release-2.2.0.md).

Windows 2.1.12 supplies the same public `PROXY_MANAGED` bearer directly in its loopback provider configuration. It does not require Codex to inherit `OPENAI_API_KEY` and does not write or remove OpenAI credential environment values. macOS keeps its existing environment configuration. Connect the new TokenX and reopen Codex once to load the updated provider. See [the Windows desktop authentication fix](docs/windows-auth-fix-2.1.12.md).

The macOS 2.1.9 release includes the new verification entry and trusted legacy-session migration, alongside 2.1.8's verified model discovery, native Ultra eligibility and learned request compatibility. The current artifact is `dist/TokenX.app` for Apple Silicon and Intel. Old ZIPs, obsolete executables, duplicate apps and previews were removed from `dist`; the app running from the Desktop was left untouched. Build the current Windows executable on the Windows machine when needed. Local macOS builds use ad-hoc code signing and are not Apple-notarized.

## License

MIT
