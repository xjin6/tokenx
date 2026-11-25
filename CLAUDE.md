# TokenX

Local bridge that proxies inference for Codex. TokenX is the current product name; runtime storage and provider identifiers use TokenX. Existing TokenX device/session identities remain stable during upgrades.

## NEVER kill a running TokenX or Kobashi process

**Kobashi is the user's live connection to the AI they are talking to right now — including this session.** Killing it cuts the conversation mid-flight. There is no "quick restart"; the user is left with a dead client and no way to tell you so.

Do not run any of these, in any form:

- `pkill -f kobashi` / `pkill -f Kobashi.app` / `pkill -f kobashi-arm64`
- `killall Kobashi` / `killall TokenX`
- `kill <pid>` against a kobashi or Kobashi.app process
- `launchctl kickstart -k` on anything kobashi-related

This holds even when it seems obviously necessary — installing a new build, freeing port 18921/18923, "just for a second". It is never worth it. **Ask the user to restart it themselves**, then wait.

The same applies to Claude Desktop (`/Applications/Claude.app`) when it is the surface the user is talking through.

### If a task seems to require a restart

Do the part that doesn't, then stop and hand off:

> The new build is at `dist/TokenX_Mac.zip`. To install it: finish active work, quit the running bridge from its menu, extract the ZIP with macOS Archive Utility outside OneDrive, replace `/Applications/TokenX.app`, and relaunch.

Editing files, building, and verifying logic against a copy are all fine — none of that needs the process down.

## Ports

- `18921` — Codex bridge (`~/.codex/config.toml` → `model_providers.tokenx`)
- `18922` — TokenX interface and control API

The Codex provider is written at startup and restored on exit. A port showing as busy is normal operation, not a stale process to clean up.

## Config injection

`writeCodexConfig()` injects; `restoreCodexConfig()` undoes it.

`stripInjectedCodexConfig()` exists because the old restore path deleted the user's entire `config.toml` when no `.bak` was present, taking their notify/marketplaces/plugins/mcp_servers config with it. Keep restore surgical — remove only the injected `model_provider` line and `[model_providers.*]` section, never the file.

## Session state

TokenX stores only non-sensitive preferences in `~/.tokenx/session.json`. Device keys and activation sessions use macOS secure storage through `native/macos/device-key.swift`, or Windows CNG/TPM and DPAPI through `native/windows/device-key.cs`. Windows encrypted session files live under the current user's `%LOCALAPPDATA%/TokenX/identity/`; do not read or clean the production `v1` identity during tests. Native checks use random `test-*` namespaces and preserve all live identities. Long-lived GitHub tokens belong only in Cloudflare Secrets, never client files, source code, logs, or test artifacts.

Do not read, migrate, or upload the live Kobashi `~/.kobashi/session.json` as part of TokenX activation. That legacy credential belongs to the user's running bridge. Model catalogs remain under `~/.tokenx/`. New Codex configuration uses the `tokenx` provider; older TokenX-owned entries migrate by their complete loopback/display-name signature. Do not reintroduce historical names or reference artwork into client packages.

The local administrator's service-secret backup is under `~/.tokenx-admin/`, outside this cloud-synced workspace. Do not print it or commit it. The user will configure their GitHub Token directly in the Cloudflare dashboard.

## Repository layout

- `index.js` remains the real application entry and uses client modules in `src/`.
- `assets/` keeps client UI, original artwork and public configuration at their existing paths.
- Native sources are grouped under `native/macos/` and `native/windows/`.
- Hosted code is grouped under `services/cloudflare/` and `services/edgeone/`; server pricing data is under `services/shared/`.
- Public documentation is indexed by `docs/README.md`. The ignored private administrator guide remains at `docs/TokenX-Admin-Guide.md`.
- Existing npm entry commands, `scripts/` filenames, `dist/` artifacts and `output/` provenance paths remain stable. Folder organization alone does not authorize an application restart, deployment or credential migration.

## Build

```bash
npm run build:mac     # staged pkg + swiftc + bundle + verified ZIP → dist/TokenX_Mac.zip
npm run build:win     # pkg + system csc → single tokenx.exe and matching one-EXE Windows ZIP in dist
```

Version comes from `package.json` only. The macOS command delegates to `scripts/build-local.js`, which copies approved client sources to a unique local temporary directory. `build-mac-app.sh` stamps only that copy through the `/* BUILD_STAMP */` marker; the working source is never stamped or overwritten on exit. Don't hard-code the version anywhere else.

macOS publishes only `dist/TokenX_Mac.zip` and its `.sha256` sidecar. Compiler output, the unpacked app and extraction checks stay outside OneDrive and are removed after success or failure. `TOKENX_BUILD_TMPDIR` can select local scratch; tool dependencies continue using the existing `TOKENX_DEPENDENCY_ROOT` cache. Neither may point into the repository or OneDrive. Do not bypass the staging wrapper. Source changes during a build block publication rather than silently overwriting the user's edits.

The ZIP must pass the updater's archive validation and a real extraction check: 755 permissions for wrapper, both runtimes and device helper; expected CPU architectures; valid complete bundle signature. Existing legacy `dist/TokenX.app` is not automatically deleted or used as a build target. Archive it only after the user has a verified replacement. Extract installation ZIPs outside the checkout: `open -a TokenX` can select a same-ID build copy instead of the installed app.
