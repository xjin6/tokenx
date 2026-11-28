# TokenX 2.4.4 client packages

Built on November 26, 2026 from the general TokenX source. The packages contain the approved Codex, Claude and Grok interface, per-code service permissions, shared allowance display, service-icon launch controls and stable window sizing. They use `https://auth.tokenx.dns.army` for licensing.

## Distribution files

| Platform | File | Bytes |
| --- | --- | ---: |
| Mac, Apple Silicon and Intel | `dist/TokenX_Mac.zip` | 37,312,725 |
| Windows x64 | `dist/tokenx.exe` | 58,194,744 |
| Windows x64, compressed | `dist/TokenX_Windows.zip` | 21,603,408 |

The Mac ZIP contains the current `TokenX.app`; the Windows ZIP contains one `TokenX.exe`. SHA-256 sidecars accompany the distribution files. The historical unpacked `dist/TokenX.app` is not the 2.4.4 delivery; use the newly built ZIP.

## Validation

The complete pre-build client suite passed 821 tests with 15 platform/native skips. Twelve isolated macOS lifecycle and WebKit layout checks passed. Both Mac architectures contain the exact approved UI, licensing configuration, update public key and Codex image. The extracted ZIP passed bundle version, executable permissions, architecture and ad-hoc signature checks.

The Windows EXE was cross-built on macOS using the official Node 22.23.2 Windows runtime and the unchanged device helper from a directly verified native Windows 2.4.3 build. All 48 JavaScript inputs and seven embedded assets were checked byte for byte. PE architecture, GUI subsystem, 2.4.4 version resources, icons and single-file ZIP integrity passed. The new EXE has not been run on Windows; the retained native `--self-test` is available for Windows validation. Cross-build reports explicitly distinguish this from the prior helper's TPM/DPAPI verification.

Cross packaging preserves verified native evidence outside OneDrive and writes a separate trial record. A native helper source change requires a Windows build. The focused cross-build tests and independent packaging review passed.

Both platforms' shared source hashes match. Build scratch directories were removed, and previous packages/native evidence were retained outside OneDrive. No installed app, live client configuration or device identity was changed.

## Publication status

Published to the signed stable update feed on November 26, 2026. Tencent EdgeOne deployment `dphw353zp36r` serves both artifacts while retaining all four older downloads. Full public downloads matched the signed size and SHA-256 before publication.

The first installer deployment briefly used an older relay allowlist and blocked Admin capability discovery after password submission. It did not change either administrator password or the database. The relay was restored from the production superset and redeployed as `dphw353zp36r`; full and limited administrator authentication, 20 activation records, two token sources, Record access boundaries and the update feed were verified afterward. Regression tests now cover capability discovery and all Record routes.

TokenX checks at startup, every six hours, and when the user selects **Check for updates**. Clients older than 2.4.4 receive the `available` state on both Mac architectures and Windows x64; the update icon shows its notification dot. The user then downloads and explicitly confirms installation in the client UI. A 2.4.4 client reports `up-to-date`.

The public feed exactly matches the locally signed Ed25519 envelope, uses `no-store`, and is available through the existing Tencent relay. Publication details are in `output/release-2.4.4-publication.json`. The production Admin and server already support the three services; see [the Admin rollout](admin-services-20261126.md).

Machine-readable evidence: `output/client-packages-2.4.4.json`, `output/macos-2.4.4-build-verification.json`, and `output/windows-2.4.4-package-verification.json`.
