# Admin home-screen icon

The iPhone icon is `services/cloudflare/public/tokenx-app-icon.png`, rendered from
`services/cloudflare/public/tokenx-ios-icon.svg`. It has a full, opaque white background;
iOS applies the outer corner mask. The desktop icon in `assets/` intentionally
has different padding and must not be copied over this web icon.

The X artwork uses `viewBox="118 0 70 56"`. Keep that viewBox in the nested SVG
when positioning it on the 1024 × 1024 canvas. Scaling its absolute coordinates
without subtracting the original X origin puts the entire logo off canvas and
produces a valid but completely white PNG. This caused the October 25, 2026 bug.

Render using:

```sh
rsvg-convert -w 1024 -h 1024 services/cloudflare/public/tokenx-ios-icon.svg -o services/cloudflare/public/tokenx-app-icon.png
```

Before deploying, visually inspect the full image and a 180 px rendition. Check
that the image is opaque, has white corners, and has a substantial blue-purple
logo entirely inside the canvas. HTTP 200 or image dimensions alone do not
validate its contents.

Admin's apple-touch-icon and the web manifest both reference
`/tokenx-app-icon.png?v=3`. Keep these version parameters in sync and advance
them when replacing an icon cached by iOS. The manifest uses `purpose: "any"`;
this artwork is not advertised as safe for every Android mask shape.

The existing EdgeOne relay already permits the PNG and manifest paths and
forwards them from the Worker with no-store headers. Replacing these existing
assets only requires publishing the Worker assets; a separate EdgeOne deploy is
unnecessary. Always verify the actual PNG downloaded from
`https://auth.tokenx.dns.army/tokenx-app-icon.png?v=3`, compare its SHA-256 to the
local image, and check the live Admin and manifest references.

Verified release on October 25, 2026: Worker version
`4483f0bf-8311-40c1-affd-2a8c13ced073`. The PNG downloaded through the production
Tencent hostname exactly matches the inspected local asset (SHA-256
`a299d14f5871e828accb1fa13649864ba22ad336c22f7f2b127cc572ef0c2735`).
The 1024 px PNG is opaque RGB, with artwork bounds `(143, 226, 881, 798)` and
white corners. Its full-size and 180 px renders were visually inspected. The
live Admin and manifest both select v3. Existing installed iOS shortcuts may
retain their earlier icon until removed and added again.
