# TokenX 3.1.1

Based on Kobashi 3.1.1 (`f4e328f`, ledger `a623c79`). Both native targets include the complete WorkBuddy AI bridge and proactive Codex outbound image compaction. TokenX activation, device identity, quotas, accounting, inbox and signed updates remain product-specific.

WorkBuddy uses independent protocol-4 service permission. Existing accounts default to off; administrators can enable it without replacing the activation code. All five modules share the existing account allowance. The personal WorkBuddy profile receives only an owned model overlay and a local gateway key. Official login, conversations, MCP, Remote Host and workspaces stay untouched.

Codex outgoing Responses requests have a 28 MiB / 64-image safety budget. Only the temporary request is compacted, oldest images first; local chats remain unchanged. Text, tool relationships, reasoning and exact numbers remain. An oversized text-only request still returns a standard 413. Existing bounded recovery and license checks remain in force.

Production is deployed by selectively merging into the downloaded current full Worker. Generic source must not replace Record, limited-admin or source-credit allocation modules. Migration 0028 adds only a default-off WorkBuddy permission. The rollback version and verification receipt are recorded with the publication evidence.

## Verified builds

All three artifacts use source commit `6fd7fe784d5ccf5e3a586f3bd3fdb40d06fd428a`. Their218-file source maps are byte-identical and every digest was checked against Git. Mac packages were built and tested locally on macOS/arm64; Windows was built and self-tested by the Windows job in [Actions 48142365664](https://github.com/xjin6/tokenx/actions/runs/48142365664). The additional Mac CI job subsequently passed all race/vet, Admin, Cocoa lifecycle, rendered-reference and package checks. Both jobs in Actions 48142365664 completed successfully. The shipped Mac packages remain the verified local builds; no public asset was replaced after publication.

| Package | Bytes | SHA-256 |
| --- | ---: | --- |
| TokenX-macOS-arm64.zip | 4413625 | `26520e1da1f7e7722434d3af6ffc074a18cf2f84036061b87d6f57c512ac17b4` |
| TokenX.zip (Universal updater) | 8906051 | `3eeba99a981056aa7574cf157c388aa5c1d2148ccdec2645058ad44145c6359c` |
| TokenX.exe | 10359808 | `2c00028f99a255cff05e524f82e990ccf9d81ba9c5e40ff4d2f19d55a52ee7b3` |

The full Go race suite passed 835 test/subtest events, with 5 platform skips; vet passed. The Admin/licensing suite passed 256 of 258 checks, with 2 device-helper platform skips. The isolated production candidate passed 187 of 189 checks, with 2 platform skips. Cocoa passed 46 assertions and six rendered states. Admin WebKit passed 27 layouts (360–1280px, all allowance modes). The Windows native job also passed the full race/vet and 256 Admin/licensing checks.

The Universal ZIP passed both old JS and native Go updater archive inspection, real extraction, strict complete signature validation, executable 755 modes, architecture checks and the ARM runtime self-test. Intel was architecture-checked rather than executed. All 21 shipped files were scanned: no Node runtime, HTML UI, AppleDouble files or Kobashi string was found. New install packages remain outside OneDrive; no running applications were replaced or restarted.

## Production backend

- Active version: `463fc86d-39be-4295-9f51-482211436764`.
- Rollback point: `ca892efb-c490-4344-806a-6e22af609b41`.
- Migration: `0028_workbuddy_service.sql`; all 20 original licenses retain their prior fields and permissions, with WorkBuddy off by default.
- All 11 bindings and runtime/operational settings preserved. Fifteen production modules remain byte-identical, including Record, limited-admin enforcement dependencies, source reconciliation and its December 8 outage protections.
- 89 live checks passed across the Cloudflare authority and Tencent entry, including signed v1/v2/v3/v4 activation, independent grant, revocation, stale edits, asset hashes, admin roles and Record access boundaries. A single disposable fixture was removed afterward. No paid inference or fabricated usage was submitted; no rollback occurred.

For shared-account billing, an admitted stream that produced output but was interrupted before final usage leaves an unpriced receipt. A rejected HTTP 400 contributes no request or credits. This distinction was validated explicitly rather than hiding unknown usage.

## Public release and in-app update

[TokenX v3.1.1](https://github.com/xjin6/tokenx/releases/tag/v3.1.1) is a public stable release. The Apple Silicon package is a manual download; existing Mac updaters use the verified Universal archive. Windows uses the native x64 EXE.

Tencent project `makers-2kccyarjztfk` was updated through the existing CLI channel, deployment `dpg8usbqa5jq`. Older 2.4.4 and 2.5.0 downloads remain available. Full public GET downloads of both signed updater artifacts matched their lengths and SHA-256 before the signed feed was changed. No signing key, admin password or client identity changed.

The live signed feed advertises 3.1.1 at `/v1/releases/latest`. Existing 2.5.0 and 3.1.0 updater checks report `available` for Mac arm64, Mac x64 and Windows x64; 3.1.1 reports `up-to-date` on all three. No unattended installation or application restart was performed.

Publication receipt: `output/release-3.1.1-publication.json`. Backend receipt: `output/production-workbuddy-release-20261209.json`. Build packages and validation caches stay outside OneDrive under the local TokenX release cache.
