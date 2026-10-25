# Admin devices and manual order — local UI review

> 历史 UI review 记录；当前功能与部署入口以 [项目 README](../../README.md) 和 [文档索引](../README.md) 为准。

Preview: `output/preview/admin-devices-preview.html`

Rebuild: `node scripts/build-admin-devices-preview.js`

This self-contained HTML uses only simulated in-memory records. It has no API requests, credentials, real activation/device operations, or persistence after reload. Production assets are read as the base UI, never modified by this builder.

Review interactions:
- Edit-name icons occupy the same rightmost grid position for every user.
- Row handles support pointer dragging (including touch) and Up/Down keys. Reordering automatically selects Custom; switching to another sort and back retains the custom order in this page session.
- Creation fields are User name, Token source, Devices, Quantity, Expires on. The expiration group is 248px at desktop width; the overall page width is unchanged.
- Devices means the maximum allowed devices per code, not how many are already linked. New codes default to 1 allowed device.
- Click Total time to open usage history and change Allowed devices. The mock distinguishes “1 of 2 devices linked.” Lowering the allowance below the linked count is blocked in this prototype; actual device unbinding policy is not implemented.
- Single-digit minute values use 00–09 formatting; Jamie demonstrates 04 min.

Verified in browser: equal edit-icon x positions, real pointer drag, keyboard reorder, alternate sort then Custom restoration, creating a 2-device mock code, editing device allowance, and no document overflow at 420px. Production enforcement, persisted custom order and shared multi-device quota accounting were released after approval; see `multi-device-release.md`.

Latest layout refinement: daily allowance/reset sits to the right of the name; Devices is the fourth summary alongside Today used, Remaining and All-time total. Clicking its linked/allowed value expands editing. The usage dialog fixes the background body while open, contains overscroll, and restores the original page scroll position on close. Browser checks reached the dialog bottom (109px), continued scrolling without moving the background (-680.5px), and verified the restored page offset (680.5px); all four summaries align on one row at 420px without document overflow.
