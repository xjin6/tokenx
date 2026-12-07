# Repository structure

This layout groups the client, native platform code and hosted services without
changing the hosted service responsibilities. Since 3.0.0, `cmd/tokenx` is the
native application entry. The existing root npm commands remain available;
`index.js` and `src/` are retained as the 2.5.0 behavior reference.

```text
tokenx/
├── cmd/tokenx/              Native Go application entry
├── cmd/build/               Staged native build and verification
├── internal/                Native bridge, licensing, messages/update and Win32 UI
├── index.js                 Retained 2.5.0 application reference
├── src/                     Retained JavaScript client behavior reference
├── assets/                  Original UI reference, native artwork and public config
├── native/
│   ├── macos/               Native window and secure-storage helper
│   └── windows/             CNG/DPAPI device helper
├── services/
│   ├── cloudflare/          Worker, Admin/Support assets, migrations and tests
│   ├── edgeone/             Tencent entry, download handler and release catalog
│   └── shared/              Server-side credit pricing data
├── scripts/                 Stable command entry points and preview templates
├── test/                    Client, transport and integration regression tests
├── docs/
│   ├── guides/              Current operator and maintenance guidance
│   ├── features/            Implemented behavior and protocol contracts
│   ├── releases/            Dated release/build evidence
│   ├── design/              Historical UI reviews
│   └── research/            Investigations and earlier alternatives
├── dist/                    Existing distributable App/EXE/ZIP files, ignored
├── output/                  Build records, previews and historical evidence
├── package.json
├── package-lock.json
├── README.md
└── CLAUDE.md                Agent operating constraints
```

## Boundaries

Native client implementation lives in `internal/`; `src/` and `assets/ui.html`
remain regression references. Public service configuration and updater trust keys
remain in `assets/`. Cocoa and the platform credential helpers live in `native/`,
while Win32 UI lives in `internal/desktop`. Installed device-storage locations
remain unchanged.

Each hosted service keeps its own package/configuration files. Relative imports
to server pricing data resolve through `services/shared/`. Service source
directories are not the same as a complete deployment stage: EdgeOne installer
parts are prepared outside OneDrive by its staging helper.

Scripts remain at their established paths because build commands, release
workflows, test fixtures and operator instructions refer to them directly. Their
[navigation guide](../scripts/README.md) groups commands by purpose without
adding duplicate wrappers or breaking existing entry points.

## Commands

The everyday commands continue to run from the repository root:

```sh
npm start
npm test
npm run build:mac
npm run build:win
npm run tools:prepare
npm run tools:path
```

Cloudflare commands now address its grouped location:

```sh
npm --prefix services/cloudflare run dev
npm --prefix services/cloudflare run tools:prepare
```

Build on the matching native platform. A directory reorganization does not
require building, installing or restarting an application, or deploying a
service. Existing artifacts in `dist/` remain the previous verified builds until
a separate build is requested.

## Where new files belong

- Native client behavior goes in `internal/`; hosted API behavior stays with its service.
- Client artwork stays in `assets/`; web-only Admin/Support assets stay under
  `services/cloudflare/public/`.
- Feature rules belong in `docs/features/`; dated release results belong in
  `docs/releases/`. Add a link in the documentation index when adding a document.
- Generated preview pages belong in `output/preview/`, and compiled development
  helpers in `output/native/`. Current build manifests keep the stable names
  `output/last-macos-build.json` and `output/last-windows-build.json`.
- Keep old source snapshots and release evidence clearly dated. `output/` is
  ignored by Git, but not everything inside it is automatically disposable.
- Tool dependencies and temporary build/deployment stages belong outside
  OneDrive; repository lockfiles describe how to reconstruct them.

The private administrator guide remains at `docs/TokenX-Admin-Guide.md`, covered
by its existing ignore rule. Credential files, release private keys, live device
identities and tool authentication state must not be copied into public docs or
deployment stages. Hidden `.edgeone/` and `.wrangler/` folders are tool-managed
state, not product source.

Historic build reports may contain the original source paths as provenance.
Those records are kept unchanged; current documentation and executable script
paths use the new layout.
