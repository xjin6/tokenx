# TokenX

Unlimited tokens. The latest OpenAI models. All in Codex.

TokenX connects Codex, Claude and Grok through the configured account source. Users connect with a TokenX activation code. The local client manages the service bridges; the hosted service manages service permissions, codes, devices, expiration, shared usage limits and customer support.

The current source version is **2.5.0**. Codex models can use a verified same-family Fast endpoint, and Codex sessions can generate or edit images through the account's Copilot image model. The client presents Codex, Claude and Grok controls with a shared account allowance. Services that an administrator has not enabled are unavailable. Service icons open their applications, and their hover glow follows the corresponding switch. Native ChatGPT login and the stable enabled-preference behavior are retained.

## What the product includes

- A dark desktop interface with the TokenX wordmark, Codex/Claude/Grok controls, plan expiration and the account's shared usage mode.
- Administrator-configured device allowance for each code. Device usage is added together: two devices used for four hours each consume eight hours.
- One allowance mode per code: no limit, daily connected time, or a total AI-credit allowance. Daily time resets at the user's configured Beijing-time boundary; total credits do not reset daily.
- AI-credit estimates derived from returned model usage and the versioned price table. Estimates are not the provider's invoice, and older activity cannot be reconstructed.
- Admin and customer Support pages, administrator messages in the client, and signed application-update metadata.
- Verified model discovery, native reasoning capability matching and streaming compatibility. Version 2.3.1 preserves supported old provider IDs so existing Codex conversations can reconnect after an upgrade.
- Native ChatGPT account/workspace authentication by default while model requests remain on the TokenX gateway. Exiting restores the prior provider without rolling back the native account.
- A stable enabled-preference switch: temporary verification or quota pauses update status and activity indicators without flipping the user's saved choice.
- Click a service icon to open its application. Mac and Windows use a 400 × 576 logical content size, with a full pixel-animation footer and consistent spacing.

## Repository map

| Location | Responsibility |
| --- | --- |
| [index.js](index.js) | Stable application entry: connection lifecycle, local proxy and UI server |
| [src/](src/) | Reusable client modules: identity, licensing, Codex settings, models, usage, inbox and updater |
| [assets/](assets/) | Client interface, original artwork, application icons and public service/update configuration |
| [native/](native/) | macOS window and secure-storage helpers; Windows device-key and secure-storage helper |
| [services/](services/) | Cloudflare authorization/Admin/Support service, Tencent EdgeOne entry, shared server pricing data |
| [scripts/](scripts/README.md) | Build, verification, preview, release and maintenance commands |
| [test/](test/) | Client and integration regression tests; service tests stay with the service |
| [docs/](docs/README.md) | Operator guidance, feature contracts, releases, design records and research |
| `dist/` | Verified Mac ZIP and Windows distribution files; not source control |
| `output/` | Build provenance, verification reports, preview outputs and retained historical evidence |

See [repository structure and conventions](docs/repository-structure.md) for where new files belong. Entry-point and script filenames remain compatible with existing commands; original client assets and published artifacts remain at their established paths.

## Development and builds

Run these commands from the repository root:

```sh
npm start
npm test
npm run build:mac
npm run build:win
```

`npm start` runs the client and still requires a valid activation. The proxy listens on `127.0.0.1:18921`; the client interface uses `127.0.0.1:18922`.

Use `npm run build:mac` on macOS to produce `dist/TokenX_Mac.zip` and its SHA-256 sidecar. Source stamping, compiler output, the unpacked app, and ZIP extraction checks stay in a disposable local directory outside OneDrive. Use `npm run build:win` on Windows x64 to produce `dist/tokenx.exe` and the matching `dist/TokenX_Windows.zip`. The Windows native helper is embedded in the EXE. Existing historical build records remain in `output/`; they do not describe a new build automatically.

On macOS, `npm run build:win -- --cross` can package the current Windows client when a verified native Windows EXE/build record and unchanged helper source are available. It preserves that native evidence outside OneDrive, verifies the official Windows runtime and all embedded files, and records that the new EXE has not been executed on Windows. A changed native helper requires a Windows build. Cross trial records use `output/last-windows-cross-build.json`; `--no-publish` leaves current distribution files and their canonical build record untouched.

Build tools are installed and reused in a per-machine temporary cache outside OneDrive. Do not run a separate `npm ci` in this checkout. `npm run tools:prepare` prepares the build-tool cache, and `npm run tools:path` prints its location. Source manifests and lockfiles stay in the repository.

The default test suite uses temporary fixtures and mocked service/process operations. Optional native checks are listed in the [script guide](scripts/README.md); production acceptance and credential-maintenance scripts are separate, explicit operations. Do not stop a running TokenX or Kobashi process to test or reorganize this repository.

## Services and publishing

The public pages are [Admin](https://auth.tokenx.dns.army/admin) and [Support](https://auth.tokenx.dns.army/support). Tencent EdgeOne serves the public entry and forwards approved requests to the Cloudflare Worker. D1 remains the authority for activation, device bindings, quotas and support records.

Cloudflare commands use the service directory:

```sh
npm --prefix services/cloudflare run dev
npm --prefix services/cloudflare run tools:prepare
```

Deployment commands are documented in [service operations](docs/guides/cloudflare-operations.md) and the [EdgeOne guide](services/edgeone/README.md). Before every EdgeOne deployment, run `node scripts/stage-edgeone-release.js` and deploy its complete temporary directory, including declared installer parts. Uploading only the service source directory would omit update downloads.

Building a client does not publish an update. Release publication additionally uploads verified installer files and signs the version metadata. Clients check at startup, periodically, and on demand; installation is an explicit user action. The first client version with updater support needs manual installation. See [client messages and updates](docs/features/client-messages-and-updates.md).

## Runtime and operator notes

Native account mode is the default on new installations and upgrades. Activate
TokenX, enable the bridge, and click the existing Codex icon. Sign into the
official desktop if it does not already have an account. No preference file is
needed. An optional local override in `~/.tokenx/codex-native-auth.json` can retain
legacy API-key mode:

```json
{"enabled": false}
```

Native mode sets `requires_openai_auth=true` for TokenX and its verified
compatibility providers, while preserving the existing credential store and
native login. On upgrade, an exact legacy `PROXY_MANAGED` placeholder file is
replaced with its native ChatGPT backup if available, otherwise removed so the
official app can sign in. Backups and unrelated credentials remain intact;
a missing auth file never restores a logged-out account. Model inference still
requires a valid TokenX activation and available quota; the gateway uses its
licensed upstream credential and omits incoming ChatGPT credentials from the
upstream request. No account credentials are imported from another bridge.
An explicit `{"enabled":true}` remains supported. See
[native account and switch behavior](docs/features/native-account-and-switch.md).

The existing 32 × 32 Codex icon is now an accessible launch button, separate from
the bridge enable switch. It adds no row or menu. On macOS it reads the current
system HTTP/HTTPS/SOCKS proxy and passes it only to the official desktop's launch
environment. It does not set global HTTP/HTTPS/ALL_PROXY variables, install a CLI
adapter, or modify the official app. An already running desktop is activated
without restarting it; quit it yourself and use the icon again to adopt changed
proxy settings. Native Remote remains managed by the official desktop.

On Windows the same icon supports the registered Store desktop and standalone
desktop installations. Store activation retains package identity and its normal
Windows application environment; it is not the same proxy-injection mechanism
as macOS. The native-mode default is part of the executable; official login and
any explicit legacy override remain local to each device. See
[the icon launch contract](docs/features/codex-icon-launch.md).

Device identity and activation data remain outside the repository. macOS uses its native secure storage; Windows uses CNG keys and per-user DPAPI-protected sessions. Non-sensitive client preferences and model caches live under `~/.tokenx/`. The migration keeps the current `tokenx` provider and the TokenX display name while preserving verified compatibility definitions.

AI-credit reporting in time/unlimited modes normally batches completed requests about every five minutes; credit-limited accounts settle promptly. Admin's user-list Refresh reads customer statistics, while the token-source refresh reads upstream account usage. See [usage modes](docs/features/quota-modes.md) and [AI-credit accounting](docs/features/ai-credit-accounting.md).

The client is packaged locally with an ad-hoc Mac signature or an unsigned Windows publisher identity. Building and signature checking do not by themselves prove a native installation/restart cycle. Historical mainland-network probes are documented evidence, not a guarantee for every network.

The local complete administrator guide remains at `docs/TokenX-Admin-Guide.md` and is excluded from Git because it contains the administrator credential. Service secrets, real activation sessions and release private keys must not enter source control or client packages.

## License

MIT
