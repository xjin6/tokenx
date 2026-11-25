# Large request recovery and diagnostics

Status: implemented in the standard TokenX source on 2026-11-20. This is a
client-side change; existing installed clients need a new build to receive it.
No hosted service, activation database or official release feed was changed.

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
