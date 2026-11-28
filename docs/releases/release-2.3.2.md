# TokenX 2.3.2 — Mac release

> Retention update, November 28, 2026. The Mac and Windows installers were hash-verified and archived outside OneDrive, then removed from the active Tencent download directory. Their signed release record remains in D1 and this document remains the historical record.

Published 2026-10-29, 15:04 Beijing time. This release improves activation and
usage verification on slow or unstable networks. The detailed findings and
regression cases are in [the reliability review](client-verification-reliability-20261029.md).

## Artifacts and publication

- Local application: `../../dist/TokenX.app`, version 2.3.2, 100,404,771 bytes.
- Architectures: Apple Silicon and Intel; universal native wrapper and device helper.
- Hosted update: <https://auth.tokenx.dns.army/downloads/TokenX-2.3.2-mac.zip>.
- Update ZIP: 36,879,009 bytes.
- SHA-256: `f7f70f37fa4ca0f632585a134bdaf3649db97d2eec28bab7de2a4242876fa61f`.
- Public signed feed: <https://auth.tokenx.dns.army/v1/releases/latest>.
- Tencent deployment: `dpi5xqj8ru44`, existing project `makers-2kccyarjztfk`.
- Publication evidence: `../../output/release-2.3.2-publication.json`.
- Build provenance: `../../output/last-macos-build.json`.

The public download was read in full and passed the updater's Ed25519 manifest,
exact length, SHA-256 and ZIP validation before the release metadata was published.
App bundle code-signature verification and client branding checks passed. The
build used a source snapshot outside OneDrive; recorded inputs still matched the
workspace after packaging. The previous Mac app was preserved in the local
`~/Library/Caches/TokenX/previous-releases/` directory.

All three declared Mac archives, 2.3.0, 2.3.1 and 2.3.2, were retained in the
complete Tencent stage. Deployment used the existing CLI login. No authority
Worker deployment, database migration or customer-record modification was needed;
only the authenticated signed release record was added. Unrelated pending Admin
and source-assignment changes were not part of this deployment.

## User update behavior

TokenX checks at startup, every six hours and when the user explicitly checks.
An available version displays the update icon's notification dot. The user chooses
Download, then confirms Restart and install. Installation is not forced silently.
Verification against the public feed returned `available` for 2.3.0 and 2.3.1 on
both `arm64` and `x64`, and `up-to-date` for 2.3.2 on both architectures.

Existing activation codes and device identities continue to work. No running
application was stopped, replaced in `/Applications`, or launched during this
release. Native installation/restart was not executed as part of acceptance.

## Validation and Windows follow-up

- Full suite: 566 tests, 556 passed, 10 platform skips, zero failures.
- Release staging/download/publication checks: 16 passed, zero failures.
- Production `/health` returned HTTP 200 after deployment.
- `git diff --check` passed.

The initial publication above contained only Mac. Windows 2.3.2 was subsequently
built and passed its packaged self-test on Windows. The registry now permits an
append-only missing-platform supplement to its latest version, while freezing
the signing-key identity, all existing release metadata and artifact fields.
This lets Windows 2.3.2 join the existing Mac 2.3.2 feed without relabeling binaries
or hiding the Mac update. It still requires a valid new signature from the
original release key. The supplement was signed on the original Mac and published
on 2026-10-29 at 16:28 Beijing time. Both platforms now appear in the signed 2.3.2
feed, with the Mac artifact unchanged. See [the Windows follow-up](windows-release-2.3.2.md)
for the complete download, signature and updater verification results.
