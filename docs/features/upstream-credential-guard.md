# Upstream credential revocation protection

Deployed 2026-10-09: Worker `2fc172ec-a91b-4fce-9d17-aa2b559ae06d` at 100% traffic. Deployment and public verification are recorded in `output/upstream-credential-guard-release.json`.

## Behavior

- Every cache belongs to an HMAC fingerprint of the current GitHub Secret, its Secret name and source ID. A Secret change immediately selects a different cache; legacy `sources.cached_token` is never read by the new implementation.
- Successful authorization checks are shared by a source for at most 60 seconds. The check performs a fresh GitHub Copilot credential exchange, validating the current GitHub credential and its Copilot authorization. Client force-refresh requests cannot bypass this shared budget.
- An administrator's Check connection always performs a fresh exchange before querying the model catalog. It returns `credentialCheckedAt` and the UI says Verified only on success.
- Confirmed 401 or non-rate-limited 403 responses clear the affected credential's Copilot cache and block further grants. Starts, heartbeats and status requests return the existing terminal `authorization_changed` code, so current clients—including unlimited clients—stop at their next successful verification attempt without a client rebuild. Signed stops may still refund unused time and never grant access.
- Timeouts, malformed responses, redirects, 429, and 403 with rate-limit headers are transient errors, not newly confirmed revocations. They do not grant access from stale cache. A previously confirmed invalid credential stays invalid through a later transient error until a successful revalidation.
- New and old credential generations have separate cache and usage rows. AES-GCM additional authenticated data binds ciphertext to its source and fingerprint. Nonce-owned locks, rereading state after acquiring the lock, and guarded writes prevent delayed checks from overwriting another result or erasing a revocation.
- Concurrent checks coalesce with bounded waits. Each active source normally needs no more than one exchange per minute; subsequent clients reuse that result. Admin checks intentionally bypass the TTL. Credentials not used for 30 days are cleaned by the existing hourly job.
- Version/preview URLs are disabled through `preview_urls: false`, so public historical test releases cannot bypass the current implementation. The current Worker origin remains enabled for the existing Tencent relay. Do not re-enable historical public version URLs as a staging shortcut.

No activation code, device binding, daily quota, expiry, custom order, or source ID is rewritten by this protection. A recovered source continues to serve its existing codes. A client logged out after confirmed source rejection may need to reconnect with its original activation code.

## Timing and limits

Validation is request-driven, not a per-second background poll. Active current clients normally report approximately every 50 seconds with a daily cap or every 290 seconds without one. Detection depends on the 60-second shared validation window and the next report/renewal. Admin Check connection bypasses that window immediately.

This does not revoke a Copilot credential already extracted from a client at GitHub. Provider-side invalidation or that credential's real expiry still governs direct use outside TokenX. The observed incident involved a 24-hour expiry; do not assume every future credential has that exact lifetime. Network loss prevents fresh authorization; existing short client grants remain bounded by their deadlines.

## Verification

- Full suite: 315 passed, 9 platform-specific skips (including native Windows checks unavailable on this Mac).
- Local real workerd/D1: 8 checks, including an unchanged unlimited desktop client stopping after a confirmed source revocation; upstream requests were mocked.
- Regressions cover cache reuse after revocation/rotation, fresh admin checks, all grant/report paths, old in-flight success/failure, stale snapshots before lock acquisition, encrypted-cache transplantation, nonce loss, coalescing, transient errors, stop refunds and client force-refresh abuse.
- Authenticated remote release check confirms a fresh credential exchange, model catalog, current usage, and preservation of the pre-release activation-code/source mapping. Real credentials are never printed by the check.

Source files: `services/cloudflare/src/source-credentials.js`, `source-admin.js`, `worker.js`; migration `0013_source_credential_cache.sql` is additive. Local runtime check: `scripts/check-multi-device-local.mjs`. Production release check: `scripts/check-credential-guard-release.mjs https://auth.tokenx.dns.army`.

Production verification returned 29 models after a fresh credential exchange, current usage, and unchanged identities/source associations for all 14 pre-release activation records. Both tested historical version URLs returned HTTP 404; the current Worker origin and canonical Tencent entry remained HTTP 200.

Seven additional canonical-entry client checks passed after deployment (activation, independent usage/renewal, pause isolation, device allowance, custom ordering and revocation). The synthetic test code and its data were removed.
