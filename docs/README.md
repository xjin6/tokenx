# TokenX documentation

Start with the [repository README](../README.md) for the current product and
commands, or [repository structure](repository-structure.md) for file placement.
Feature documents describe the implemented contracts. Release and design files
retain dated evidence; a historic "pending" statement is not current deployment
status.

## Guides

- [Service operations](guides/cloudflare-operations.md): authorization service,
  configuration, administrator workflow and deployment commands.
- [Repository storage](guides/repository-storage.md): local caches, retained
  artifacts, earlier cleanup records and OneDrive measurement limits.
- [Admin home-screen icon](guides/admin-home-screen-icon.md): opaque iPhone icon,
  rendering checks and cache-version rules.
- The complete local administrator guide remains at
  `docs/TokenX-Admin-Guide.md`. It is intentionally excluded from Git and may be
  absent in a fresh clone. It contains the local administrator credential.

## Feature contracts

- [Native client](features/native-client.md): Go/Cocoa/Win32 migration, preserved activation and server contracts, native builds and validation boundaries.
- [TokenX feature updates](../FEATURE_UPDATES.md) tracks Codex changes synchronized from Kobashi, their verification scope and release status.
- [Codex icon launch](features/codex-icon-launch.md): existing-icon desktop launch,
  per-app macOS proxy settings, Windows activation and preserved authorization.
- [Native account and stable switch](features/native-account-and-switch.md):
  native ChatGPT login, gateway credentials, stable requested state and pauses.
- [Large request recovery](features/payload-size-recovery.md): bounded lossless
  HTTP 413 recovery, local diagnostics and the comparison with the original bridge.
- [Changing a code's source](features/source-switching.md): Admin's source
  dropdown, preserved code/history, and when connected devices adopt a change.
- [Usage modes](features/quota-modes.md): no limit, daily time, or total credits.
- [AI-credit accounting](features/ai-credit-accounting.md): reported token
  counters, pricing estimates, queueing and Admin display.
- [Connected time](features/connected-usage.md): connected-time measurement and
  its original rollout; later quota details are in Usage modes.
- [Client messages and updates](features/client-messages-and-updates.md): Support
  delivery, read receipts, signed releases and installation flow.
- [Support email notifications](features/support-email-notifications.md): event
  delivery, retries, quotas and operator verification.
- [Upstream credential guard](features/upstream-credential-guard.md): token
  revocation checks and bounded credential caching.

## Release and implementation records

- [TokenX 3.1.1 WorkBuddy and large-request recovery](releases/native-3.1.1.md)

- [TokenX 2.5.0 Codex Fast and image tooling](releases/client-packages-2.5.0.md)
- [GitHub Usage outage and source-credit recovery, December 8](releases/source-credit-recovery-20261208.md)
- [TokenX 2.4.4 Mac and Windows packages](releases/client-packages-2.4.4.md)
- [Admin and three-service permissions, November 26](releases/admin-services-20261126.md)
- [2.3.1 provider compatibility fix](releases/provider-compatibility-fix-2.3.1.md)
- [2.3.0 credits, messages and updater release](releases/release-2.3.0.md)
- [Windows 2.3.0](releases/windows-release-2.3.0.md)
- [Multi-device authorization and custom order](releases/multi-device-release.md)
- [Daily limits 2.2.0](releases/daily-limits-release-2.2.0.md)
- [Windows 2.2.0](releases/windows-release-2.2.0.md)
- [EdgeOne recovery, October 18](releases/edgeone-recovery-20261018.md)
- [Model discovery and Ultra 2.1.8](releases/codex-model-sync-2.1.8.md)
- [Windows provider authentication 2.1.12](releases/windows-auth-fix-2.1.12.md)
- [Earlier Windows authentication 2.1.11](releases/windows-auth-fix-2.1.11.md)
- [Windows single executable 2.1.10](releases/windows-single-exe-2.1.10.md)
- [Windows 2.1.7](releases/windows-release-2.1.7.md)

Build hashes and concrete deployment results remain under `output/`; these
documents do not replace the matching version's build record.

## Design review history

- [Devices and manual order](design/admin-devices-ui-review.md)
- [Client branding and fixed layout](design/client-branding-and-ui-review.md)
- [Daily limits](design/daily-limits-ui-review.md)
- [Support portal](design/support-portal-ui-review.md)

These files explain earlier HTML reviews and their constraints. Current preview
generators are listed in the [script guide](../scripts/README.md).

## Research and diagnostics

- [Original activation design](research/cloudflare-activation-plan.md)
- [Mainland access options](research/mainland-activation-options.md)
- [Upstream revocation audit](research/upstream-revocation-audit.md)
- [Work-browser authentication diagnostic](research/work-browser-auth-diagnostic.md)

## Service-specific references

- [Tencent EdgeOne entry and deployment](../services/edgeone/README.md)
- [Worker support-email implementation](../services/cloudflare/SUPPORT_EMAIL.md)
