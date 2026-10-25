# TokenX

Unlimited tokens. The latest OpenAI models. All in Codex.

TokenX connects the Codex desktop app or CLI to models available through the configured GitHub Copilot source. Users connect with a TokenX activation code. The local client manages the Codex connection; the hosted service manages codes, devices, expiration, usage limits and customer support.

The current source version is **2.3.1**. This repository organization keeps the existing application behavior, activation identities, asset locations, build commands and distribution paths.

## What the product includes

- A dark desktop interface with the TokenX wordmark, a centered Codex control, plan expiration and the account's usage mode.
- Administrator-configured device allowance for each code. Device usage is added together: two devices used for four hours each consume eight hours.
- One allowance mode per code: no limit, daily connected time, or a total AI-credit allowance. Daily time resets at the user's configured Beijing-time boundary; total credits do not reset daily.
- AI-credit estimates derived from returned model usage and the versioned price table. Estimates are not the provider's invoice, and older activity cannot be reconstructed.
- Admin and customer Support pages, administrator messages in the client, and signed application-update metadata.
- Verified model discovery, native reasoning capability matching and streaming compatibility. Version 2.3.1 preserves supported old provider IDs so existing Codex conversations can reconnect after an upgrade.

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
| `dist/` | Current Mac App and Windows distribution files; not source control |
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

Use `npm run build:mac` on macOS to produce `dist/TokenX.app`. Use `npm run build:win` on Windows x64 to produce `dist/tokenx.exe` and the matching `dist/TokenX_Windows.zip`. The Windows native helper is embedded in the EXE. Build records remain in `output/last-macos-build.json` and `output/last-windows-build.json`.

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

Device identity and activation data remain outside the repository. macOS uses its native secure storage; Windows uses CNG keys and per-user DPAPI-protected sessions. Non-sensitive client preferences and model caches live under `~/.tokenx/`. The migration keeps the current `tokenx` provider and the TokenX display name while preserving verified compatibility definitions.

AI-credit reporting in time/unlimited modes normally batches completed requests about every five minutes; credit-limited accounts settle promptly. Admin's user-list Refresh reads customer statistics, while the token-source refresh reads upstream account usage. See [usage modes](docs/features/quota-modes.md) and [AI-credit accounting](docs/features/ai-credit-accounting.md).

The client is packaged locally with an ad-hoc Mac signature or an unsigned Windows publisher identity. Building and signature checking do not by themselves prove a native installation/restart cycle. Historical mainland-network probes are documented evidence, not a guarantee for every network.

The local complete administrator guide remains at `docs/TokenX-Admin-Guide.md` and is excluded from Git because it contains the administrator credential. Service secrets, real activation sessions and release private keys must not enter source control or client packages.

## License

MIT
