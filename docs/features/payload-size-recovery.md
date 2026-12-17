# Large request recovery and diagnostics

## After 3.2.5, local changes

Codex now writes a buffered request body using Go's standard in-memory reader.
The previous custom reader could flush HTTP/1 headers before the first bytes of
the body. A confirmed request-body timeout gets one retry on a separate native
connection with the same proxy and TLS settings. The retry uses gzip when it
reduces the size and the endpoint has not rejected the encoding. Otherwise it
uses the original bytes. It shares the lossless retry budget with 413 recovery.

After a successful compressed retry, the same endpoint in the same Codex
session can start uploads of 256 KiB or more compressed for five minutes.
An explicit encoding refusal on that first attempt permits a single original
upload. An unsupported encoding after a 408 returns the original timeout.
Generic timeouts, interrupted streams and permission denials do not start
upload recovery. Every replay still requires fresh admission.

The local diagnostic fields `connectionWaitMs`, `connectionReused`,
`uploadWriteMs` and `writeCompleted` describe the local HTTP transport.
Completing a write does not prove the service received the entire request.
For a license failure, `license_error` records the stage (`preflight` or
`after_admission`), status and an allowlisted reason. No unfiltered service
error text is saved. A simulated slow time heartbeat reproduced the old
502 before any model upload. A separate HTTP/1 test reproduced repeated
408s on a reused connection. These fixtures cannot identify the actual
network or hardware conditions of an individual report.

## Upload timeouts in 3.2.5

The Windows report showed an upstream HTTP 408 saying that the service
timed out reading the request body. This can happen below the 413 size
limit. A complete, recognized upload-timeout response on a Codex Responses
POST permits a single lossless gzip attempt if the resulting body is
smaller. It shares the existing 413 gzip budget. Authorization, source
identity, cancellation and the original Codex toggle generation are checked
again. A local pause can drain an existing stream but prevents further attempts.

This 408 alone never permits omitting historical images. A generic timeout,
an interrupted connection, an SSE event or an ordinary server failure does
not trigger a replay. A server rejecting gzip on this recovery path returns
the original 408 to the client. See
[the isolated upload tests](../../internal/bridge/upload_timeout_test.go).

## Image protection retained from 3.1.1

Before sending Responses JSON to Copilot, the native bridge enforces a 28 MiB
outbound safety budget and 64 inline image slots. It substitutes oldest images
first in a temporary request copy, preserving text, tool relationships, reasoning,
unknown fields and exact numbers. Saved chats and image files are untouched;
the next turn can continue in the same conversation. An oversized request that
remains after image reduction returns a standard 413 without an upstream charge.
The bounded gzip and historical-image recovery described below remain available
for explicit upstream size errors. See [3.1.1 validation](../releases/native-3.1.1.md).

Status: native source extended and packaged on 2026-12-07. The current
`dist/3.1.0` Windows x64 and Apple Silicon artifacts contain this follow-up. The
retained JavaScript reference still implements the original lossless-only
2026-11-20 behavior. No hosted service, activation database, live identity or
public update feed was changed.

## December 7 findings

The reported failures were not reproduced against a live model account. The
inspected local diagnostic metadata contained 117 successful requests, including
28 inline images and request bodies up to 14,296,608 bytes. The cached model
catalog nevertheless advertises `max_prompt_images: 1`; that field is therefore
not enforced as a Responses limit. No universal 50-image cap is assumed.

Copilot also uses a definite HTTP 400 error of the form
`invalid_request_body: too many images: maximum allowed for model ... is 10, got 13`.
Some gateways describe payload overflow using 403. The classifier recognizes
explicit image-count/byte-size errors on 400/403/413/422, while preserving ordinary
authorization, policy, invalid-image and individual-image-size failures. Flat,
nested and string error envelopes all give denial signals precedence.

The installed Codex `0.174.0-alpha.17` source (public commit `097a2c3`) was checked:
custom providers compact through ordinary `/responses`; a normal sampling turn
that receives `context_length_exceeded` ends rather than compacting and replaying
that same turn. Compaction may run before the next turn. TokenX does not relabel
image overflow as token overflow to claim seamless recovery.

References: [Codex source](https://github.com/openai/codex/tree/097a2c3/codex-rs),
[observed Copilot image-count error](https://github.com/sherlockBJ/copilot-api/pull/4).

## Current native recovery contract

Normal requests are untouched. Recovery happens only after a definite upstream
validation refusal and before any response stream is delivered to Codex.

1. A byte-size rejection permits one lossless gzip retry, only if smaller.
   Image-count errors skip gzip because it cannot change the image count.
2. If necessary, one additional Responses retry replaces eligible **older** image
   parts with explicit text markers. A known image cap removes only the excess,
   oldest first; an unknown cap or persistent byte limit omits eligible older
   images. Byte recovery must also make the serialized body smaller.
3. The latest multipart user input and subsequent tool images remain intact.
   All text, tool calls/results, call IDs and other request fields are retained,
   including exact JSON integers. Both function and custom tool output content
   arrays are supported. Original chat files and images are never rewritten.
4. The marker states that an image was omitted and **no image summary was
   generated**. This is request-side image omission, not semantic summarization;
   visual details of an omitted image require reattachment when needed.
5. Unknown image shapes, server-owned history (`previous_response_id`,
   `conversation`, item references) and ambiguous current-turn boundaries are
   not rewritten. Explicit turn IDs are honored when present; current Codex
   custom-provider serialization usually strips them. Adjacent untagged user
   messages are conservatively protected as one input.
6. Gzip and historical-image recovery each have a single budget shared across
   bounded authentication/parameter retries. Those retries reuse the reduction
   rather than restoring the original oversized history. Unsupported gzip may
   fall back to smaller ordinary JSON. Every send rechecks access/source state.
7. Failed requests do not create usage observations; the final successful reply
   is observed once. No successful response, network error, 5xx or interrupted
   stream is replayed. A large 413 error page can still permit bounded lossless
   recovery, but cannot by itself authorize a lossy retry.

Both `/responses` and legacy `/responses/compact` are supported; the legacy route
also runs the inference permission and usage guards. Chat Completions retains
lossless gzip only. The new image fallback is native Codex Responses behavior,
not a change to the Claude/Grok/Antigravity gateways.

If the current turn alone exceeds the provider cap, or the protected/opaque
history cannot be safely reduced, the upstream refusal remains. A request over
the local 128 MiB memory guard is rejected before complete JSON parsing. The
implementation cannot guarantee arbitrary attachment counts or raise provider
limits. Terminal byte errors suggest `/compact` or smaller new attachment groups.

Successful/final responses after reduction carry `X-TokenX-Payload-Recovery:
historical_images` and an omitted-image count. Local diagnostics record
`historical_images` and numeric `historicalImagesOmitted`; they retain no prompts,
images, tools, URLs or upstream body excerpts.

Verification uses mock HTTP services, synthetic images and an isolated Worker:
same-request stream recovery, later turns adding images, gzip rejection and
decompressed limits, authorization revocation/source changes, retry bounds,
cancellation, unchanged saved input and one successful charge. See the
`history_images*`, `payload_history*` and `history_recovery_integration*` tests.
The native full Go race suite and vet are recorded in `FEATURE_UPDATES.md`.

## Historical 2.x implementation and evidence (November 20–21)

The following sections record the original lossless-only implementation and
its earlier tests. The December 7 native contract above supersedes its retry
rules; no earlier test-build artifact was replaced during this source work.

Mac test build 2.3.4 was prepared on 2026-11-21 at
`/Users/xinjin/Desktop/TokenX-413-Test-2.3.4/TokenX.app`, with a short README beside
it. The bundle contains Apple Silicon/Intel executables, passes ad-hoc signature
and branding checks, and includes the new payload/diagnostics modules. It was not
launched, installed or published to the official update feed. Build provenance is
in `output/tokenx-2.3.4-413-macos-build.json`.

## Evidence and comparison

The supplied macOS diagnostic report describes 40–117 MB conversation files,
20–28 MB JSONL entries, embedded base64 images and HTTP 413. It does not contain
the actual failed HTTP body length, response headers, client build version or
an upstream request ID. A transcript file is not the HTTP request, so those
observations support a payload-size hypothesis without proving a specific limit.

The inference route in the inspected source is:

`Codex → 127.0.0.1:18921 → api.githubcopilot.com`

An OS-configured proxy can carry the outbound TLS connection. Tencent EdgeOne
and the licensing Worker handle authorization/telemetry, not model request bodies.
Raising their 8/64 KiB authorization or reporting limits would not resolve this
inference error. The original local inference handler buffered the request and
forwarded it without an explicit body limit, request compression or 413 recovery.

The inspected Kobashi 2.1.6 source behaves the same for Codex request buffering,
outbound body encoding and 413 forwarding. Its model context/auto-compaction
calculation is the same apart from branding (up to 1,000,000 context tokens and
an auto-compaction ceiling of 900,000, further bounded by upstream metadata).
Token counts do not measure serialized image/base64 bytes.

Kobashi's additional request-compatibility branch handles the explicit 400
`Encrypted function output content could not be decrypted or decoded.` It is
not a 413 fix and has not been copied into this change. TokenX's authorization,
credit measurement and related reports are separate from the inference body.

The OpenAI public Codex client source inspected on this date enables Zstd request
compression conditionally for its own OpenAI/Codex backend; that does not establish
gzip support at Copilot. The public SSE tests also distinguish the structured
`context_length_exceeded` error from transport failures. TokenX therefore does not
mislabel every 413 as a token-context failure or assume a provider limit.

References:

- <https://github.com/openai/codex/blob/main/codex-rs/core/src/client.rs>
- <https://github.com/openai/codex/blob/main/codex-rs/codex-api/src/sse/responses.rs>

## Recovery contract

Normal requests retain their original uncompressed transport. Only a definite
upstream HTTP 413, received before any client response is sent, permits a gzip
recovery attempt for a JSON Responses or Chat Completions request.

- Gzip is lossless: no messages, tools, images, instructions or stored history
  are removed, summarized or resized. The provider receives identical decoded
  bytes, except for the existing verified optional-parameter compatibility rules.
- A larger or equal compressed body is not sent. Gzip runs asynchronously with
  Node's built-in compression library and requires no new packaged dependency.
- At most one payload recovery is permitted for a request. Existing bounded
  authentication and explicit optional-parameter retries retain their own limits.
- Every send, including recovery, rechecks activation and credit authorization.
  Failed 413 responses do not create an AI-credit observation.
- Network timeouts, interrupted responses and 5xx errors never cause a gzip
  replay. No successful inference is repeated to test compression support.
- A second 413, an HTTP 415 or an explicit unsupported-gzip error ends recovery.
  The response identifies the payload problem and original/retry byte lengths.
  Unknown compression support and limits after decompression remain possible;
  a successful mocked recovery is not proof of live Copilot gzip support.
- TokenX continues to report `request_body_too_large`, not
  `context_length_exceeded`. The latter could incorrectly trigger model-context
  recovery and still resend the same oversized images.

## Local bounds

The request reader enforces a 128 MiB memory guard while receiving chunks and,
for incoming gzip, while decompressing. This is a local limit, not a discovered
Copilot quota. Its 413 is labeled `source: local`; a provider rejection is labeled
`source: upstream`. Unsupported incoming encodings return 415, and malformed gzip
returns 400. Buffered upstream validation errors are limited to 64 KiB.

Outbound bodies are written in 64 KiB chunks with socket backpressure. An early
HTTP response stops further upload. A subsequent write error cannot overwrite a
definite 413 or its recovery response. A connection reset before any HTTP response
is observed remains a transport failure and does not permit a replay.

## Diagnostics

The bounded local log is at:

- macOS: `~/.tokenx/diagnostics/proxy.jsonl`
- Windows: the TokenX home directory's `.tokenx/diagnostics/proxy.jsonl`

There are at most two log files, each up to 1 MiB. Writes run asynchronously with
a bounded queue; an unavailable log directory cannot block inference. Files are
created with mode 0600 where supported. Symlinked log destinations are rejected.

Fields include the client version, a random request ID, known request path/model,
received/forwarded/compressed byte counts, inline-image and tool-output byte
counts, attempt number, upstream status, elapsed time to response headers, and
allowlisted server/request-ID headers when present. Composition counters are
bounded estimates; JSON escaping and other fields mean they need not sum to the
total body size. An incomplete scan is explicitly labeled.

The log does not contain API credentials, activation codes, device/license IDs,
prompts, replies, images, tool output, arbitrary headers, URL queries or response
body excerpts. It stays on the client and is not uploaded to Admin or Record.

While TokenX is running, open <http://127.0.0.1:18922/api/diagnostics> to obtain the
latest 60 diagnostic events as JSON. This GET endpoint uses the same local Host,
Origin and cross-site checks as the existing inbox/update controls. After a
restart, the persisted files retain earlier events; the endpoint contains only
the current process's recent events.

## Verification

Local tests use random loopback ports and mocked model services. They cover a
roughly 28 MiB image/tool request, byte-identical gzip recovery, streamed replies,
unsupported encoding, repeated 413, combined retry bounds, credit expiry before
retry, network-failure non-replay, incoming gzip expansion limits, log redaction,
rotation and local endpoint access controls. No production model request or live
Codex configuration is needed for these checks.

Final verification on 2026-11-20: 594 tests, 584 passed, 10 platform skips and
zero failures. The client branding audit and `git diff --check` also passed.
The early-rejection check uses a real disposable loopback HTTP gateway; it is
distinct from a connection reset before any HTTP response can be observed.

The affected Mac's actual failing request still needs validation after a client
update. If the provider rejects compressed bodies or applies its limit after
decompression, attachments/history must be reduced; changing TokenX cannot raise
that provider limit.
