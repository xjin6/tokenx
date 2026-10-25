# Upstream revocation/cache audit — 2026-10-09

> 调研与诊断记录；其中的历史方案和当时限制不代表当前部署。当前入口与行为见 [项目 README](../../README.md)。

The permanent implementation and release verification are documented in [upstream-credential-guard.md](../features/upstream-credential-guard.md). The observations below describe the pre-fix behavior.

## Verified findings

- Kobashi's pasted-token path validates the candidate directly against GitHub `/user` and `/copilot_internal/v2/token` before committing it.
- TokenX `getUpstream()` currently returns a cached Copilot credential before checking whether the configured GitHub Secret is present or changed. It only requires that the cached credential expire more than 120 seconds in the future.
- Admin Check connection calls this same cached path and then requests the model catalog. Success proves the temporary Copilot credential can read models, not that the configured GitHub token is still valid.
- Source usage calls GitHub with the configured GitHub token directly (with a 60-second usage snapshot cache). Thus Usage unavailable and a successful model check can coexist after revocation.
- A local isolated reproduction with fake credentials made only one upstream request: after simulated GitHub revocation, and again after replacing the Secret with an invalid value, `getUpstream()` still returned the original cached credential.
- The inspected production cache was minted at 2026-10-08 08:03:31 UTC and expired at 2026-10-09 08:03:31 UTC: 24 hours, with about 15 hours remaining when inspected. This was not a fifteen-minute-only grace period. Upstream may invalidate a temporary credential earlier; TokenX cannot infer that from GitHub-token revocation alone.

## Current rotation follow-through

The configured server GitHub credential differs from the pre-rotation fingerprint and passed direct GitHub identity and fresh Copilot credential validation. No raw credentials are included in this report.

The old server Copilot cache and usage snapshot were cleared for source `default` without changing its ID or any license row. Check connection then acquired credentials through the current GitHub Secret and returned 29 available models. All 14 recorded license-to-source associations were preserved. The private rotation checkpoint records completion and hashes only.

## Remediation identified by this audit

1. Bind cached Copilot credentials to a fingerprint of the GitHub Secret that minted them; a changed Secret must not reuse the prior cache.
2. Make Check connection validate the current GitHub credential directly before reporting success, rather than treating a cached model catalog request as a GitHub credential check.
3. Add bounded, shared credential validity checks during authorization/renewal, with explicit invalidation on confirmed credential revocation. Distinguish revoked/invalid credentials from network failures, rate limits and separate account-usage endpoint failures.
4. Stop issuing new grants from a confirmed invalid source and propagate its state to supported clients. State and stale concurrent requests must be tied to the credential fingerprint so an older deployment cannot overwrite the new credential's cache or validity state.

Already-issued Copilot credentials have been delivered to clients. Clearing this service's cache cannot forcibly revoke those credentials at GitHub. An unmodified client can be instructed to stop on subsequent validation, but immediate provider-side invalidation of an extracted credential requires upstream support (or an architecture that keeps model credentials on a gateway). A revoked GitHub token alone cannot mint fresh credentials on an independent installation.
