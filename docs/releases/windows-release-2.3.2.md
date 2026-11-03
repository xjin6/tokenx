# Windows 2.3.2 release follow-up

Status on 2026-10-29, 16:28 Beijing time: the Windows package is built, uploaded,
fully downloaded and verified, and published in the signed 2.3.2 client feed.
The original signing Mac completed the missing-platform supplement using the
existing release key. The feed now contains both Mac and Windows, with the
original Mac artifact, version, timestamp and notes unchanged.

## Built artifact

- Executable: `../../dist/tokenx.exe`, version 2.3.2, Windows x64.
- Matching single-EXE ZIP: `../../dist/TokenX_Windows.zip`.
- EXE size: 57,931,805 bytes.
- EXE SHA-256: `d8e66220641d0b37db4f36f5075210c7b32914bd8f1b40b04e30956deb83628d`.
- Download URL: <https://auth.tokenx.dns.army/downloads/TokenX-2.3.2-windows.exe>.
- Build provenance: `../../output/last-windows-build.json`.
- Part metadata: `../../output/windows-2.3.2-artifact-20261029.json`.

The package self-test passed with embedded Node 22.23.2, the bundled Windows
device helper, real TPM proof and DPAPI using disposable identities, all bundled
asset hashes, and the signed updater modules. The ZIP contains exactly one root
`TokenX.exe` matching the standalone executable. Source hashes still matched the
workspace when the verified staged artifacts were copied to `dist`. Previous
Windows artifacts were retained outside OneDrive. No live TokenX process or
production device identity was stopped, replaced or read.

Full suite after the backend change: 570 tests, 566 passed, four platform skips,
zero failures. The 34 focused release/publication/updater tests also passed.
Native update installation/restart was not executed.

## Production hosting

Tencent deployment `dp47lgaadnry` succeeded in the existing project
`makers-2kccyarjztfk`. Its complete stage retained all three Mac archives and
added Windows 2.3.2: four releases and nine static parts. The official Mac 2.3.2
and Windows 2.3.2 downloads both passed full GET, exact size, SHA-256 and ZIP/PE
validation after deployment. All four download routes returned HTTP 200; health
also returned 200. This is a hosting check, not signed feed publication.

Evidence: `../../output/windows-edgeone-deploy-20261029.log`,
`../../output/windows-2.3.2-hosting-verification.json` and
`../../output/windows-hosting-check-20261029.log`.

## Missing-platform support

Worker version `ec4eeec8-f40f-4abd-bcde-ed6ff085e3bd` was promoted on 2026-10-29.
Only the deployed `client-releases.js` module was replaced. All other deployed
modules, existing static assets and ten bindings were retained, including both
source secrets and the original D1 database. No migration was needed. Authority
and Tencent health/admin/static routes returned 200, unauthenticated release
administration returned 401, and the public signed Mac envelope remained exact.

The latest release can receive an absent platform with a valid signature from
the same release key. Its original timestamp, notes, version and published
artifact tuples remain frozen. An older version cannot be supplemented after
a newer version exists. Regression tests cover tampering, removal, key changes,
version ordering and concurrent idempotent publication.

## Completion on the original signing Mac — verified

The repository contains only the public verification key. The configured private
key `~/.tokenx-admin/release-keys/tokenx-release-1.pem` was absent on the Windows
computer and was found and verified on the original Mac. User activation Token
Codes cannot sign updates. Do not generate a
replacement key or copy the existing private key into OneDrive, chat or packages.

The prepared helper is `../../output/complete-windows-release-2.3.2.cjs`:

```bash
node output/complete-windows-release-2.3.2.cjs --publish
```

Run from this repository on the original signing Mac after hosted-byte checks
have succeeded. It checks the public feed against the original signed envelope,
matches the private key to the pinned public key, downloads and verifies both
artifacts, preserves original release metadata, signs and publishes the combined
manifest, then verifies updater states for 2.3.0, 2.3.1 and 2.3.2. Administrator
authorization is read privately from the environment or existing ignored local
guide. The helper does not print, copy or upload private-key contents. It refuses
to proceed if another release has appeared.

Publication completed successfully. Evidence is in
`../../output/release-2.3.2-windows-publication.json` and
`../../output/release-2.3.2-windows-signed-manifest.json`; the original Mac envelope
is retained separately. The public feed passed signed updater checks for Mac
and Windows: 2.3.0 and 2.3.1 report `available`, while 2.3.2 reports `up-to-date`.
The signing-host focused tests passed 33 cases, with one Windows-only case skipped
on Mac, and zero failures. Administrator authorization was loaded privately from
the Mac's existing local secret store. No private key was copied to Windows,
OneDrive, an installer or the server, and no running application was restarted.

Clients with the updater check on startup, every six hours or manually, then users
choose Download and Restart and install. Older clients without the updater need
one manual installation. This is update-manifest signing; the Windows executable
bytes remain the original verified build.
