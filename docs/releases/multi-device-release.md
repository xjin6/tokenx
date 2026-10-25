# Multi-device activation codes and administrator ordering

> 按版本保留的历史发布记录；当前源码、构建命令和目录以 [项目 README](../../README.md) 为准。

Release: 2026-10-08. Worker version `bf14dc2d-cd4b-487c-b352-1cbb60151fa7` at 100% traffic (completion recorded in `output/multi-device-release.json`). Existing Tencent entry and email settings are retained.

## Behavior

- New and existing codes default to one device. Admin can choose 1–100 devices when creating a code or edit the allowance by clicking Total time, then Devices.
- Each installation must prove possession of its own device key. A copied session does not authorize a different key. Binding is permanent until code replacement/deletion; disconnecting does not free a slot. A lower limit cannot be saved while more devices are already linked.
- Each device maintains its own run, sequence and short usage lease. Daily quota and history remain shared by the code: two devices using 30 minutes each consume 60 minutes. Parallel reservations are serialized through the existing per-license D1 revision, so increasing device allowance does not multiply quota.
- Pausing one device refunds only its unused reservation. Disable/replacement/deletion applies to every device on verification; previously issued credentials remain bounded by their existing lease/deadline.
- Current usage-protocol-2 clients work without repackaging. Legacy usage-protocol-1 clients remain supported for unlimited one-device codes; finite daily limits and multi-device codes require the current client. Native Windows tests were not executable on this Mac.
- Manual ordering is stored in D1 and available under Custom. Dragging switches to Custom. Per-page reordering reuses that page's existing order slots; other pages retain their positions. Revision checks reject stale competing changes. New codes appear at the front of custom ordering.

## UI

The allowance/reset text is 12px and Edit limit is 11px on desktop (slightly smaller allowance text on narrow screens). Name and allowance text align horizontally. Devices is a peer of the three usage summaries; its value opens editing. Dialog scrolling is isolated from the fixed background and restores the original scroll position on close. Edit-name icons have fixed alignment; copy targets stay inside the code column; Total time has no header arrow and single-digit minutes use zero padding.

## Migration and verification

`0011_multi_device_order.sql` adds device membership and allowance, device identity on daily runs, and durable custom order. Existing first bindings and usage rows are preserved. `0012_legacy_binding_rollout.sql` catches first-device bindings completed by the preceding Worker during rollout. Existing JSON usage state is interpreted as the first device's state and upgraded on the next write, without inventing historical usage.

Local verification: 304 tests passed, 9 platform-specific skips; 6 workerd/D1 checks passed using existing desktop client code and the unchanged Tencent relay, with upstream calls mocked. The real staged version passed 7 checks using one synthetic code, including two-device activation, third-device rejection, independent renewals, pause isolation, allowance editing, persisted order, and disabling both sessions. No model requests were made; the fixture was removed.

A private pre-migration database backup is stored outside this repository under `~/.tokenx-admin/backups/` with restricted permissions. Never commit or print it. After multi-device usage begins, do not roll back to a Worker that only understands a single-device daily state. For a UI-only regression, retain the multi-device backend and restore compatible frontend assets; database restoration would discard newer activity and is not a routine rollback.

The canonical production entry also passed all seven live checks and five public-page checks; both synthetic fixtures were cleaned. Real customer order and device allowances were not changed by the smoke checks.
