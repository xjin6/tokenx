# Work browser authenticated-account error — 2026-10-19

> 调研与诊断记录；其中的历史方案和当时限制不代表当前部署。当前入口与行为见 [项目 README](../../README.md)。

Reported during ordinary conversation/coding, not only explicit browsing.

The exact message `Work browser access requires an authenticated account` is absent from TokenX/Kobashi source and present in the installed desktop application's static `app.asar`. Its browser configuration builder rejects when the host is local, Work browser identity is required, browser `mcp_servers.node_repl` configuration exists, and the cached authenticated principal is absent. `buildMcpCodexConfig()` enables this requirement for `conversationDetailMode === STEPS_PROSE`; the same application maps that setting to the Work experience, versus Codex's command-detail mode. Therefore it may fail while preparing a normal turn, before model routing or an explicit browser action.

TokenX's `writeCodexConfig()` backs up an existing non-managed auth file and then writes `auth.json` containing only `OPENAI_API_KEY: PROXY_MANAGED`. This allows the model proxy but does not constitute a ChatGPT account identity, and can displace an existing ChatGPT login. Windows already sets provider-local `experimental_bearer_token` and `requires_openai_auth=false`; macOS currently uses `env_key` plus the auth-file fallback.

The exact affected customer's application version/account/mode has not been inspected. The installed application guard and the repository behavior explain the reported combination; they do not establish that every affected customer has identical settings.

Potential immediate workaround: use the Codex experience rather than Work for proxy-backed coding; if Work/browser features are needed, sign in with an eligible ChatGPT account. Re-sign-in alone can be overwritten by a subsequent TokenX Connect.

A durable client compatibility change should preserve legitimate ChatGPT account authentication and scope proxy credentials to the custom model provider, with migration/restoration tests on both platforms. It cannot manufacture account access for a user who has never signed in. This is a client-side change requiring affected clients to be updated; changing the license server or renewing TX/gh credentials does not address this guard. No app settings, auth files, client code, or production services were changed during this diagnosis.

Official Browser feature reference: https://learn.chatgpt.com/docs/browser?surface=app
