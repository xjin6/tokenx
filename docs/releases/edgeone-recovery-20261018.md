# EdgeOne recovery release — 2026-10-18

> 按版本保留的历史发布记录；当前源码、构建命令和目录以 [项目 README](../../README.md) 为准。

Status: **deployed and verified** on 2026-10-18. The original Tencent hostname, Worker, database, account source and customer activation codes remain in use.

- Tencent project: `makers-2kccyarjztfk` / `tokenx-access-entry`.
- Preview deployment: `dpmokob1otzb`.
- Production deployment: `dpu2b5xo7ieq`, replacing `dptbo3drw29a`.
- Cloudflare Worker version: `83a79806-3005-4419-8ee5-9ee772744705`, at 100% traffic, replacing `a083db7f-c6a3-44c4-acc2-93050fbb91ce`.
- Public entry: `https://auth.tokenx.dns.army`. The new relay is confirmed by `X-TokenX-Relay-Version: 2`.

## Observed incident

- `https://auth.tokenx.dns.army/health` intermittently returned an HTML 504 page.
- Another request through the entry returned an HTML 502 page with `Unable to reach origin`.
- Contemporaneous direct Worker health checks and an authenticated source-usage refresh succeeded. These samples identify an intermittent entry/origin transport failure, not a proven account-quota failure.
- During the initial attempt the Tencent console returned `TEO 云 API 返回超时` and subsequently displayed an onboarding screen despite previously listing the existing project. The initial official CLI login failed with an internal token-exchange error. A fresh login later completed successfully and the existing project was deployed through the official CLI.
- No domain change, database migration, credential rotation, client restart, paid service upgrade or changes to existing customer records were needed.

## Released changes

`services/edgeone/src/relay.mjs`:

- Configure EdgeOne's native `eo.timeoutSetting`; its documented default is 15 seconds. The existing JavaScript 25-second AbortController timer does not increase that native limit.
- Use one 25-second total budget covering response-body reads as well as response headers, including a deadline race for hosts that ignore AbortSignal.
- Retry transient transport failures at most twice, and only for GET/HEAD, signed deduplicated `/v1/usage` reports, and the `list-sources`, `source-usage`, and `license-usage-history` query actions.
- Do not replay single-use challenge/activation/renewal requests or administrative/customer mutations.
- Preserve valid JSON application errors, including authorization, throttling and service failures; do not conceal them with transport retries.
- Buffer bounded control-plane responses before returning them, reject incomplete/non-JSON API responses, and return sanitized JSON service errors instead of forwarding HTML gateway pages.
- Keep the fixed origin, original request-body bytes, authorization forwarding boundaries, no-store headers and route-specific frame restrictions.
- Keep `X-TokenX-Entry: edgeone-v1` for compatibility. Add `X-TokenX-Relay-Version: 2` and `X-TokenX-Entry-Attempts` for release verification without logging credentials.

`services/cloudflare/public/admin.js`:

- Explain gateway timeout/unavailability distinctly, including non-JSON 502/503/504 responses.
- Clear only a usage refresh's previous error after successful recovery. Preserve partial-account failures and messages owned by newer foreground actions.

## Verification

- Entry and client integration checks: 33 passed.
- New admin error/recovery checks: 6 passed.
- Full suite: 337 tests, 335 passed, 2 skipped, 0 failed; see `output/edgeone-entry/recovery-tests-20261018.log`.
- The full run exposed an existing native-test expectation left behind by the source-credential guard: after advancing time by five minutes, a new source validation is required. The fixture now asserts one initial exchange and one exchange after the 60-second validation window. The isolated native test and subsequent full suite passed. Production credential logic was not changed.
- Final preview validation: 31 requests passed, covering health, authentication, cross-origin rejection, repeated source reads, account usage, synthetic activation, second-device rejection, renewal, daily usage deduplication/heartbeat/stop and revocation. The synthetic record was deleted.
- Production validation: the same 31-request validation passed through the original Tencent domain. All 17 pre-existing activation records matched the stored hashes of their codes, source, status, binding, expiration, device and daily-limit settings, and order. No cleanup checkpoint remains.
- The canonical Tencent URL serves the exact updated `admin.js` bytes. The other 10 public assets matched the previous production assets before upload; only `admin.js` needed a new asset upload.
- Mainland public probes all returned HTTP 200 with relay version 2: Guangzhou China Telecom 819 ms, Wuhan China Unicom 1226 ms, Wuxi China Mobile 979 ms. Measurement: `2jXbwCdDb6kfNKfBv00021L63`.
- Earlier preview runs each observed a 503 on the synthetic disable operation. Those requests were not replayed; both fixtures were cleaned at the authority, and the failed results are retained in the first/second-attempt reports. A separate owned-fixture check and the final complete preview and production checks subsequently passed. The observations do not establish a deterministic cause for those two transport failures. Read retries do not imply that every future network or write-operation failure can be eliminated.

## Deployment artifacts

`output/edgeone-entry/recovery-preview-20261018.zip` contains only:

- `index.html`
- `edgeone.json`
- `package.json`
- `src/relay.mjs`
- `edge-functions/[[path]].js`

The same archive was deployed to **Preview** and then **Production** in the existing Tencent project. Its SHA-256 is `D12715E9386E1C322E149E643BF4DDCC1665957A8D0FC4684A36AE4B509D763E`. Both deployments kept the existing overseas acceleration region. CLI AI Gateway auto-configuration was explicitly skipped.

The admin JavaScript change was uploaded as a new version of the existing Cloudflare Worker and deployed at 100% after checking the previous release and bindings. Existing secrets and dashboard variables were preserved. It is not included in the EdgeOne archive.

Evidence is saved under `output/edgeone-entry/`: `recovery-preview-verification-20261018.json`, `recovery-production-verification-20261018.json`, `recovery-mainland-probe-20261018.json`, `worker-recovery-deployments-20261018.json` and `recovery-release-20261018.json`. The new `scripts/check-entry-recovery.mjs` uses an operator credential from the environment or the existing local administrator backup, keeps synthetic device credentials in memory and does not request model inference.

Users can reload the administrator page once to load the new script. Client rebuilding, reinstalling and reissuing activation codes are not required. The separately reported model `payload`/reconnect symptom still needs its exact error text; this release addresses the licensing/admin entry transport and usage refresh behavior.

Official timeout reference: https://cloud.tencent.com/document/product/1552/81897
