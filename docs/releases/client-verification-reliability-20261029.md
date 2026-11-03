# Client verification reliability review — 2026-10-29

Status: client source fixes and regression tests complete. Following the user's
release request, Mac 2.3.2 was built and published on 2026-10-29 at 15:04 Beijing
time. See [the Mac release record](release-2.3.2.md). Mac and Windows share these
fixes; Windows packaging remains a separate task on the user's Windows device.

## Report and scope

Users sometimes needed several activation attempts, then saw the Codex switch
turn off during use. No affected-device logs were available. The following are
reproduced code defects and contributing conditions, not a diagnosis of every
reported incident. Real revocation, expiry, exhausted allowance and sustained
connectivity failures still block access.

## Findings and changes

1. Verification reused model routing: direct TLS had only 2.5 seconds, and a
   configured/cached proxy could take priority over the reachable public entry.
   Verification now tries direct TLS for up to 8 seconds, then retains existing
   system/local proxy fallback. Model inference routing is unchanged.
2. The client abandoned JSON requests after 15 seconds while the Tencent relay
   allows 25 seconds. The new transport allows 40 seconds including route setup
   and the response body. It destroys late sockets without sending credentials,
   caps response bytes and never automatically replays an HTTP proof.
3. Activation/renewal had no immediate recovery for a transient failure. The
   client now retries the complete challenge/sign/prove workflow once with a
   fresh challenge and the same device identity. Backoff respects the 3-second
   challenge throttle and the authority's 15-second upstream failure cooldown.
   Terminal denials are not retried. Cancellation cannot restore an old session.
   Subsequent background renewal backoff is bounded to 5–60 seconds; the existing
   30-second license timer still controls scheduled checks.
4. Heartbeats waited `reportAfter` seconds after response receipt even though
   permission was anchored at request start. A 60-second lease plus 50-second
   reporting delay could lapse with a slow successful response. Scheduling now
   accounts for response latency and the actual time/credit deadline, with a
   margin for the next round trip. It never extends a lease. Fast unlimited
   connections retain the normal roughly five-minute reporting cadence.
5. A transient background heartbeat immediately cleared a valid credit lease.
   Such failures now preserve only the existing confirmed lease while retrying.
   Per-request credit preflight, unsettled credit reporting and accounting gaps
   remain fail-closed; a failed check cannot create allowance or extend validity.

The current UI intentionally shows its switch off when authorization is paused,
even while the user's enabled preference and device session remain present.
Recovery can therefore resume automatically. This display does not necessarily
mean that the code was disabled in Admin.

## Validation

- Baseline: 551 tests, 541 passed, 10 platform skips, zero failures.
- After fixes: 566 tests, 556 passed, 10 platform skips, zero failures.
- Five new failure scenarios were also run against the original client modules
  in an isolated temporary copy: all five failed before the fixes and pass after.
- Simulated repeated 12–14-second heartbeat responses for both time and credit
  modes; lost activation response through the actual Worker and relay using an
  in-memory database; bounded retries; disconnect/revocation during recovery;
  expiry while offline; oversized/stalled responses and late socket cleanup.
- A local HTTP fixture confirms Node uses the preselected socket and does not
  silently establish a second connection. Production TLS verification is intact.
- Read-only public `/health` checks returned HTTP 200: one direct curl check
  took 2.92 seconds; the new service transport took 1.65 seconds. These are local
  observations, not proof of connectivity from affected users or all mainland ISPs.
- Client branding audit and `git diff --check` pass. Existing unrelated Admin
  and source-assignment edits are unchanged.

No live application was launched, stopped or installed. Tests did not use live
device identities, activation codes, administrator secrets or Codex configuration.
