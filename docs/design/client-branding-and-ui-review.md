# TokenX client cleanup — local review

> 历史 UI review 记录；当前功能与部署入口以 [项目 README](../../README.md) 和 [文档索引](../README.md) 为准。

The connected Codex card has a fixed 320px maximum width and 250px height. Time, Credit, paused, exhausted, unverified and unlimited states keep the same panel and Disconnect position. Supplemental explanatory paragraphs have been removed. The compact status remains; unavailable remaining allowance is shown as a dash instead of presenting stale values as current.

The Admin Status heading and fixed-width badges now share a centered alignment, with the badge group shifted 8px left and adequate clearance from the copy control.

## Client branding and compatibility

- New macOS launchers and embedded executable names use `tokenx`, `tokenx-arm64` and `tokenx-x64`.
- Codex provider configuration, runtime helper names and transient model-verification metadata use TokenX names.
- Existing TokenX-owned provider entries migrate by their display name and full loopback/authentication signature. Unrelated providers, custom catalogs, activation codes, bound device identities and secure sessions remain intact.
- Historical reference images remain as workspace material. They are excluded by the explicit release asset allowlist in `scripts/client-assets.js` and `package.json`. Windows stages and hashes only approved assets; its native helper is freshly built in isolated staging.
- `scripts/check-client-branding.js` validates client source/asset paths and contents. Both build workflows run it before packaging and scan the resulting artifact for retired product names, including UTF-16 native strings, before release.
- Development records and tests are not shipped. Existing required third-party notices are preserved.

## Validation and release boundary

446 automated checks passed; 9 Windows-only checks were skipped on macOS. Eight browser preview states were measured at exactly 320 × 250, with an identical Disconnect position and no card overflow. Source branding validation passed for 27 runtime/asset/native inputs. The macOS launcher also passed Swift type checking without being launched. At the native 400 × 540 window size the card has no overflow and Disconnect remains fully visible; the 1200px Admin view has aligned Status centers and no code/copy overlap.

This update is local only. No online deployment, app launch or client packaging has occurred. Existing installed/dist binaries are still earlier builds. After UI approval, build fresh releases; the artifact branding gates must pass before distributing them.
