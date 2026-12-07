# Script guide

Run commands from the repository root. Script filenames remain stable so
existing npm commands, build tooling and release procedures keep working.

## Everyday builds and local checks

| Command | Purpose |
| --- | --- |
| `npm start` | Start the local client; normal activation is still required |
| `npm test` | Native Go regression tests |
| `npm run test:legacy` | Retained JavaScript behavior and unchanged service regressions |
| `npm run build:mac` | Stage outside OneDrive and build separate verified Apple Silicon/Intel archives |
| `npm run build:win` | Build the native Windows x64 EXE; macOS cross-builds verify PE/resources |
| `go run ./cmd/build -target darwin -arch universal` | Build the archive shape accepted by the current signed update feed |
| `npm run tools:prepare` / `npm run tools:path` | Prepare or locate build dependencies outside OneDrive |
| `node scripts/check-client-branding.js` | Check the client source/asset allowlist and branding |
| `npm run build:device` / `npm run test:device` | Build/check a native credential helper using disposable test identities |
| `npm run test:mac` | Native window lifecycle check with a disposable child process |
| `npm run test:mac:smoke` | Explicit interactive smoke test; opens an isolated test application |

The native build implementation is in `cmd/build`; `build-mac-app.sh` and
`build-win.sh` forward to it. Earlier Node/pkg build helpers remain as historical
references. Service development still uses `tool-dependencies.js` and `run-tool.js`
to keep dependencies outside OneDrive. See the [native client contract](../docs/features/native-client.md).

Additional local service checks use temporary databases and mocked upstreams:

```sh
node scripts/check-ai-credits-local.mjs
node scripts/check-client-communications-local.mjs
node scripts/check-multi-device-local.mjs
node scripts/check-support-email-local.mjs
```

Do not turn every `check-*.mjs` file into an automatic test sweep: several checks
listed below intentionally access production.

## HTML previews

Current combined previews:

```sh
node scripts/build-credit-review.js
node scripts/build-communications-review.js
```

Outputs remain in `output/preview/`; their data and interactions are simulated.
The other retained generators reconstruct earlier reviews:

- `build-admin-usage-preview.js`, `build-admin-sources-preview.js`,
  `build-admin-devices-preview.js`.
- `build-daily-limits-preview.js`.
- `build-support-preview.js`, `build-admin-support-preview.js`.

The sibling `admin-preview/`, `admin-devices-preview/`, `daily-preview/`,
`support-preview/`, and `communications-preview/` folders contain generator
templates. They are source inputs, not accumulated build output.

## Release preparation and publication

| Script | Effect |
| --- | --- |
| `stage-edgeone-release.js` | Prepare and verify a complete EdgeOne stage outside OneDrive; does not deploy |
| `prepare-client-release.js` | Prepare a Mac update archive or sign release metadata locally |
| `publish-client-release.js` | Verify hosted installers, publish signed metadata, and read back the public feed |

See [EdgeOne deployment](../services/edgeone/README.md) and
[client updates](../docs/features/client-messages-and-updates.md). Keep private
keys and administrator credentials outside the repository. A build alone does
not notify users of a new version.

## Explicit production acceptance checks

The following scripts are for an authorized deployment/acceptance task. They may
read operator credentials, create disposable records, change their state, or
send a synthetic support email. Read their documented workflow before running
them, and complete the matching fixture cleanup.

- `check-entry.mjs`, `check-entry-recovery.mjs`.
- `check-daily-release.mjs`, `check-multi-device-live.mjs`.
- `check-release-2.3.0.mjs`, `check-provider-compatibility-release.mjs`.
- `check-credential-guard-release.mjs`.
- `check-support-entry.mjs`, `check-support-email-flow.mjs`.

These scripts are not required for source-folder organization or ordinary local
unit tests. Never stop a running TokenX or Kobashi process as part of testing.

## Operator maintenance

- `write-admin-guide.py` generates the ignored local administrator guide from
  its public template and the protected local credential backup. Regeneration
  overwrites that guide, so preserve any additional operator notes first.
- `provision-cloudflare-secrets.py` provisions service configuration and invokes
  the guide writer. It is not a local smoke test.
- `test-support-email.mjs` exercises email delivery; it can send a real message.
- `rotate-upstream-from-kobashi.mjs` and `probe-usage.js` are retained, opt-in
  operator tools that access the earlier bridge's session. They must not be run
  implicitly during repository review or cleanup.
- `generate-icons.py` regenerates desktop artwork under `assets/`. The web-only
  iPhone icon has its own [rendering procedure](../docs/guides/admin-home-screen-icon.md).
