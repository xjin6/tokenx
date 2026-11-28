# TokenX 2.5.0 · Codex Fast and image tooling

Published November 28, 2026 for Mac universal and Windows x64.

## Behavior

- Verified same-family Copilot Fast endpoints appear as the native Codex Fast control on their base model. The endpoint stays hidden as a separate model row. Requests, compatibility checks and AI-credit telemetry use the actual Fast model.
- Codex can generate and edit images through the account's eligible Copilot image model. TokenX installs the local `tokenx_image` MCP for new threads when the native image tool is unavailable. The tool uses the licensed loopback gateway and saves original bytes under `~/.tokenx/generated_images/`.
- Source changes, credential replacement, service revocation and quota changes invalidate old model catalogs and cancel pending image/chat requests. Flare usage uses GitHub's separate text-input, cached-text, image-input, cached-image and image-output prices.

## Packages

| Target | Public file | Bytes | SHA-256 |
| --- | --- | ---: | --- |
| Mac arm64 + x86_64 | `TokenX-2.5.0-mac.zip` | 37,459,768 | `9b708a80c3aea21d078dbc7674f1e6f5f55740a0bc32874e1ed17cfe5af1a350` |
| Windows x64 | `TokenX-2.5.0-windows.exe` | 58,254,749 | `7be650f68bd4ec87c771e08e712c6e2133a814c4e5098298de9ff85665335e7c` |

The Mac archive passed extraction, executable-mode, architecture and complete ad-hoc signature checks. Both packaged Mac runtimes completed the `--image-mcp` handshake as version 2.5.0 and listed `imagegen` with empty stderr. The Windows package contains 52 verified source files and seven resources, uses the official Node 22.23.2 Windows runtime, and retains the native-tested TPM/DPAPI device helper. It was cross-built on macOS and was not executed on Windows.

## Production rollout

- Worker version `32433ac3-1567-450e-a89d-385e8db18d02` received 100% traffic before client publication. The production superset retains Record, limited-admin, Support, email and update features.
- A disposable credit-limited activation verified `imageUsageReporting`, opaque source-scoped model catalogs, Flare price authorization and rejection of an unknown image model. It was deleted afterward, leaving the original 20 records.
- EdgeOne deployment `dpwe6y8oxklx` serves 2.4.4 and 2.5.0. Full public downloads matched the signed manifest before feed publication.
- The signed feed has manifest SHA-256 `e2659cf5354b58a333930912a1cd43aac246d7789982ebbb36c313e3e752f74f`. Version 2.4.4 reports 2.5.0 available on both Mac architectures and Windows x64. Version 2.5.0 reports up to date.

## Retention

The four 2.3.x files, totaling 168,545,090 bytes, were verified and archived outside OneDrive under `~/Library/Caches/TokenX/hosted-releases/2.3.x/`, then removed from the active Tencent release directory. Their signed D1 history and repository records remain. Version 2.4.4 stays online as the previous generation.

The complete source suite passed 917 tests with 10 platform-related skips. Twelve macOS lifecycle/layout checks and the production-service superset suite also passed. No real image generation was used for rollout verification.
