const fs = require("fs");
const path = require("path");
const { codexImageMcpLaunchConfig, runCodexImageMcp } = require("./src/codex-image-mcp");

// Both desktop and stdio entry points report the same packaged version.
let APP_VERSION = "0.0.0", APP_DATE = "";
/* BUILD_STAMP */
if (APP_VERSION === "0.0.0") {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf-8"));
    APP_VERSION = pkg.version || APP_VERSION;
  } catch {}
}
if (process.argv.includes("--image-mcp")) {
  runCodexImageMcp({ version: APP_VERSION }).catch(error => {
    console.error("[TokenX Image MCP]", error.message);
    process.exitCode = 1;
  });
  return;
}

const http = require("http");
const https = require("https");
const net = require("net");
const tls = require("tls");
const { imageEndpointForPath } = require("./src/codex-image-generation");
const { createCodexImageGateway } = require("./src/codex-image-gateway");
const { execSync, execFileSync, spawn } = require("child_process");
const {
  injectCodexConfig,
  restoreCodexConfigContents,
  isTokenXManagedConfig,
  isTokenXManagedAuth,
  parseCodexNativeAuthPreference,
} = require("./src/codex-config");
const { migrateNativeAuth } = require("./src/codex-native-auth");
const {
  EMPTY_CATALOG_MODEL_ID,
  buildTokenXModelCatalog,
  migrateLegacyTokenXModelCatalog,
  loadBundledCodexModelCatalog,
  writeModelCatalogAtomic,
  getTokenXModelCatalogPath,
  selectCopilotOpenAIModels,
} = require("./src/codex-model-catalog");
const { createResponsesSseNormalizer, normalizeModelAliasHeaders } = require("./src/responses-sse-normalizer");
const { normalizeCodexRequest, retryCodexRequest } = require("./src/codex-request-compat");
const { resolveCodexServiceTier } = require("./src/codex-service-tier");
const { CodexModelCapabilities } = require("./src/codex-model-capabilities");
const { CodexClientLifecycle } = require("./src/codex-client-lifecycle");
const { probeCodexModel } = require("./src/codex-model-probe");
const { createCodexProbeTransport } = require("./src/codex-probe-transport");

const { LicenseClient } = require("./src/license-client");
const { createServiceTransport } = require("./src/service-transport");
const { createDeviceIdentity } = require("./src/device-identity");
const { UsageReporter } = require("./src/usage-reporter");
const { AiCreditReporter } = require("./src/ai-credit-reporter");
const { ClientInbox } = require("./src/client-inbox");
const { AppUpdater } = require("./src/app-updater");
const { createClientControl, createCodexPreferenceController } = require("./src/client-control");
const { createCodexDesktopLauncher, createCodexOpenHandler } = require("./src/codex-desktop-launcher");
const { createClaudeBridge } = require("./src/claude-bridge-lifecycle");
const { createClaudeSettings } = require("./src/claude-settings");
const { createClaudeDesktopLauncher, CLAUDE_LAUNCH_ERRORS } = require("./src/claude-desktop-launcher");
const { createDesktopOpenHandler } = require("./src/desktop-open-handler");
const { createGrokBridge } = require("./src/grok-bridge-lifecycle");
const { GROK_LAUNCH_ERRORS } = require("./src/grok-desktop-launcher");
const { createUsageObserver } = require("./src/ai-credit-usage");
const { MAX_ERROR_BYTES, readProxyBody, writeProxyBody, smallerGzip, payloadComposition,
  isCompressionRejection, payloadTooLargeResponse } = require("./src/proxy-payload");
const { createProxyDiagnostics } = require("./src/proxy-diagnostics");
const { createWindowsEnvironment } = require("./src/windows-environment");
const { createWindowsDashboard } = require("./src/windows-dashboard");

const DEBUG = process.argv.includes("--debug");
const log = (...a) => console.log(...a);
const dbg = (...a) => { if (DEBUG) console.log(...a); };

// ─── Last-resort crash guards ──────────────────────────────────────────────
// The bridge proxies long-lived streaming responses. A single unhandled error
// on any socket/stream (upstream reset mid-response, a listener that throws)
// would otherwise take the whole process down — turning one failed request into
// "Connection closed mid-response" and then ConnectionRefused for every request
// after, since nothing is left listening on the proxy ports. Log and keep
// serving instead; the affected request already failed, but the bridge lives.
process.on("uncaughtException", (e) => {
  log(`[Bridge] uncaughtException (ignored, staying up): ${e && e.stack ? e.stack : e}`);
});
process.on("unhandledRejection", (e) => {
  log(`[Bridge] unhandledRejection (ignored, staying up): ${e && e.stack ? e.stack : e}`);
});

// ─── Browser detection ─────────────────────────────────────────────────────
function findBrowser() {
  if (process.platform === "darwin") {
    const home = process.env.HOME || "";
    const candidates = [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      "/Applications/Arc.app/Contents/MacOS/Arc",
      path.join(home, "Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
      path.join(home, "Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"),
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) return p;
    }
    return null;
  }
  // Windows
  const candidates = [
    process.env["ProgramFiles(x86)"] && path.join(process.env["ProgramFiles(x86)"], "Microsoft\\Edge\\Application\\msedge.exe"),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, "Microsoft\\Edge\\Application\\msedge.exe"),
    process.env["ProgramFiles(x86)"] && path.join(process.env["ProgramFiles(x86)"], "Google\\Chrome\\Application\\chrome.exe"),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, "Google\\Chrome\\Application\\chrome.exe"),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Google\\Chrome\\Application\\chrome.exe"),
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  for (const cmd of ["msedge", "chrome"]) {
    try { const r = execSync(`where ${cmd}`, { stdio: "pipe", windowsHide: true }).toString().trim().split("\n")[0]; if (r) return r.trim(); } catch {}
  }
  return null;
}

const BROWSER_PATH = process.platform === 'darwin' && findBrowser();
const windowsDashboard = process.platform === 'win32' && createWindowsDashboard({
  env: process.env, home: process.env.HOME || process.env.USERPROFILE,
  pageAlive: () => Date.now() - lastHeartbeat < 5000,
});

function openAppWindow(url) {
  if (process.platform === "darwin") {
    if (BROWSER_PATH) {
      spawn(BROWSER_PATH, [`--app=${url}`, "--window-size=400,616", "--no-default-browser-check"], {
        detached: true, stdio: "ignore",
      }).unref();
    } else {
      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    }
  } else if (windowsDashboard) {
    windowsDashboard.open(url).catch(error => dbg('[TokenX] Dashboard open failed:',error.message));
  }
}

const COPILOT_API = "api.githubcopilot.com";
const PROXY_PORT = 18921;
const UI_PORT = 18922;
const windowsEnvironment = createWindowsEnvironment({ proxyPort: PROXY_PORT, manageCredentials: false });

// ─── System proxy detection ────────────────────────────────────────────────
// Detect the OS-level proxy and route upstream Copilot requests through it, so
// users behind a VPN/proxy work without touching global env vars. Only the
// Bridge's own outbound traffic is affected — other apps are untouched.
//
// Supports three deployment styles transparently:
//   1. HTTP(S) system proxy   (Clash/Surge/privoxy "system proxy" mode)
//   2. SOCKS5 system proxy    (Shadowsocks, Trojan, Clash SOCKS mode)
//   3. TUN / virtual-NIC mode (Clash TUN, corporate VPN) → no proxy set,
//      traffic is captured at the network layer, so a direct connection works.
//
// Returned URL's protocol ("http:" vs "socks5:") tells the caller which tunnel
// to build. A null return means "connect directly" (covers case 3).
function detectSystemProxy() {
  // Env vars win. ALL_PROXY is the conventional home of a SOCKS proxy; the
  // HTTP(S)_PROXY vars may themselves carry a socks5:// scheme.
  const envProxy = process.env.HTTPS_PROXY || process.env.https_proxy
    || process.env.HTTP_PROXY || process.env.http_proxy
    || process.env.ALL_PROXY || process.env.all_proxy;
  if (envProxy) {
    try { return new URL(/:\/\//.test(envProxy) ? envProxy : `http://${envProxy}`); } catch {}
  }
  try {
    if (process.platform === "darwin") {
      const out = execSync("scutil --proxy", { stdio: ["ignore", "pipe", "ignore"] }).toString();
      // Prefer an HTTP(S) proxy when present…
      if (/HTTPSEnable\s*:\s*1/.test(out) || /HTTPEnable\s*:\s*1/.test(out)) {
        const host = (out.match(/HTTPSProxy\s*:\s*([^\s]+)/) || out.match(/HTTPProxy\s*:\s*([^\s]+)/) || [])[1];
        const port = (out.match(/HTTPSPort\s*:\s*(\d+)/) || out.match(/HTTPPort\s*:\s*(\d+)/) || [])[1];
        if (host && port) return new URL(`http://${host}:${port}`);
      }
      // …otherwise fall back to a SOCKS proxy (Shadowsocks/Trojan/Clash-SOCKS).
      if (/SOCKSEnable\s*:\s*1/.test(out)) {
        const host = (out.match(/SOCKSProxy\s*:\s*([^\s]+)/) || [])[1];
        const port = (out.match(/SOCKSPort\s*:\s*(\d+)/) || [])[1];
        if (host && port) return new URL(`socks5://${host}:${port}`);
      }
    } else if (process.platform === "win32") {
      // REG QUERY accepts one /v filter, so query the key once for both values.
      const out = execSync('reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"', { stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).toString();
      if (!/ProxyEnable\s+REG_DWORD\s+0x1/.test(out)) return null;
      const server = (out.match(/ProxyServer\s+REG_SZ\s+(\S+)/) || [])[1];
      if (!server) return null;
      if (server.includes("=")) {
        const parts = server.split(";").map(part => part.trim());
        const httpHp = (parts.find(s => s.startsWith("https=")) || parts.find(s => s.startsWith("http=")) || "").split("=")[1];
        if (httpHp) return new URL(`http://${httpHp}`);
        const socksHp = (parts.find(s => s.startsWith("socks=")) || "").split("=")[1];
        if (socksHp) return new URL(`socks5://${socksHp}`);
      } else {
        return new URL(`http://${server}`);
      }
    }
  } catch {}
  return null;
}

// Build a CONNECT tunnel through an HTTP proxy, returning a TLS socket to the
// origin. Optional timeoutMs bounds the tunnel+TLS handshake (not the later
// stream), so a dead proxy fails fast instead of hanging the request.
function connectViaProxy(proxyUrl, targetHost, targetPort, timeoutMs) {
  return new Promise((resolve, reject) => {
    let timer = null, settled = false;
    const sock = net.connect(Number(proxyUrl.port) || 80, proxyUrl.hostname, () => {
      const auth = proxyUrl.username ? `Proxy-Authorization: Basic ${Buffer.from(decodeURIComponent(proxyUrl.username) + ":" + decodeURIComponent(proxyUrl.password || "")).toString("base64")}\r\n` : "";
      sock.write(`CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\nHost: ${targetHost}:${targetPort}\r\n${auth}\r\n`);
    });
    const ok = (v) => { if (settled) return; settled = true; if (timer) clearTimeout(timer); resolve(v); };
    const no = (e) => { if (settled) return; settled = true; if (timer) clearTimeout(timer); try { sock.destroy(); } catch {} reject(e instanceof Error ? e : new Error(String(e))); };
    if (timeoutMs) timer = setTimeout(() => no(new Error("proxy timeout")), timeoutMs);
    let buf = "";
    const onData = (chunk) => {
      buf += chunk.toString();
      if (buf.includes("\r\n\r\n")) {
        sock.removeListener("data", onData);
        if (!/^HTTP\/1\.[01] 200/i.test(buf)) return no(new Error(`Proxy CONNECT failed: ${buf.split("\r\n")[0]}`));
        const tlsSock = tls.connect({ socket: sock, servername: targetHost });
        tlsSock.on("secureConnect", () => ok(tlsSock));
        tlsSock.on("error", no);
      }
    };
    sock.on("data", onData);
    sock.on("error", no);
  });
}

// Build a tunnel through a SOCKS5 proxy (Shadowsocks / Trojan / Clash-SOCKS),
// returning a TLS socket to the origin. Zero-dependency RFC 1928 client with
// optional username/password (RFC 1929) auth. Sends the destination as a host
// name (ATYP=domain) so DNS is resolved on the proxy side — important when the
// origin is only reachable through the tunnel.
function connectViaSocks5(proxyUrl, targetHost, targetPort, timeoutMs) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(Number(proxyUrl.port) || 1080, proxyUrl.hostname);
    let timer = null, settled = false;
    const fail = (e) => { if (settled) return; settled = true; if (timer) clearTimeout(timer); try { sock.destroy(); } catch {} reject(e instanceof Error ? e : new Error(String(e))); };
    const done = (v) => { if (settled) return; settled = true; if (timer) clearTimeout(timer); resolve(v); };
    if (timeoutMs) timer = setTimeout(() => fail(new Error("socks timeout")), timeoutMs);
    sock.on("error", fail);

    const user = proxyUrl.username ? decodeURIComponent(proxyUrl.username) : "";
    const pass = proxyUrl.password ? decodeURIComponent(proxyUrl.password) : "";

    // Read exactly n bytes from the socket, buffering across chunks.
    let buf = Buffer.alloc(0);
    let want = null, cb = null;
    const pump = () => {
      while (want != null && buf.length >= want) {
        const out = buf.subarray(0, want); buf = buf.subarray(want);
        const f = cb; want = null; cb = null; f(out);
      }
    };
    const onData = (d) => { buf = Buffer.concat([buf, d]); pump(); };
    sock.on("data", onData);
    const read = (n, f) => { want = n; cb = f; pump(); };

    // Handshake done: stop intercepting the socket and hand any bytes that
    // arrived after the SOCKS reply back to the stream, so the TLS layer
    // sees a clean, complete byte sequence.
    const handoff = () => {
      sock.removeListener("data", onData);
      if (buf.length) sock.unshift(buf);
      const tlsSock = tls.connect({ socket: sock, servername: targetHost });
      tlsSock.on("secureConnect", () => done(tlsSock));
      tlsSock.on("error", fail);
    };

    sock.on("connect", () => {
      // Greeting: offer "no-auth" (0x00) and, if we have creds, user/pass (0x02).
      const methods = user ? [0x00, 0x02] : [0x00];
      sock.write(Buffer.from([0x05, methods.length, ...methods]));
      read(2, (rep) => {
        if (rep[0] !== 0x05) return fail(new Error("SOCKS5: bad version from proxy"));
        const method = rep[1];
        if (method === 0xff) return fail(new Error("SOCKS5: no acceptable auth method"));
        const sendConnect = () => {
          const host = Buffer.from(targetHost, "utf8");
          const req = Buffer.concat([
            Buffer.from([0x05, 0x01, 0x00, 0x03, host.length]),
            host,
            Buffer.from([(targetPort >> 8) & 0xff, targetPort & 0xff]),
          ]);
          sock.write(req);
          read(4, (head) => {
            if (head[1] !== 0x00) return fail(new Error(`SOCKS5: connect failed (code ${head[1]})`));
            const atyp = head[3];
            const skip = atyp === 0x01 ? 4 + 2 : atyp === 0x04 ? 16 + 2 : null;
            const finish = handoff;
            if (skip != null) read(skip, finish);
            else read(1, (l) => read(l[0] + 2, finish)); // domain: 1 len byte + name + port
          });
        };
        if (method === 0x02) {
          const u = Buffer.from(user, "utf8"), p = Buffer.from(pass, "utf8");
          sock.write(Buffer.concat([Buffer.from([0x01, u.length]), u, Buffer.from([p.length]), p]));
          read(2, (a) => { if (a[1] !== 0x00) return fail(new Error("SOCKS5: auth rejected")); sendConnect(); });
        } else {
          sendConnect();
        }
      });
    });
  });
}

// ─── Auto-discovery of local proxies ──────────────────────────────────────
// When the OS advertises no proxy (detectSystemProxy → null) we first try a
// direct connection. That covers TUN-mode VPNs and corporate full-tunnel VPNs.
// But a very common real-world setup is "proxy app is running with a local
// port open, but the user never ticked 'set as system proxy'": Clash/Surge/
// v2rayN/Shadowsocks all do this. The OS shows no proxy, and a direct
// connection to Copilot fails. To make TokenX zero-config in that case, we
// probe the well-known local proxy ports and reuse whichever can actually
// tunnel a verified TLS session to the Copilot API.
//
// Probing only happens after a direct attempt fails, so TUN / full-tunnel /
// system-proxy users never pay for it. The discovered proxy is cached and
// re-validated lazily; a failure clears the cache so a restarted proxy heals.
const PROBE_HOST = COPILOT_API; // api.githubcopilot.com — the real upstream
const PROBE_TIMEOUT = 1500;
const PROBE_CANDIDATES = [
  // [scheme, port] — ordered by popularity among GUI proxy clients.
  ["http", 7890], ["socks5", 7891],   // Clash / Clash Verge / Mihomo
  ["http", 1087], ["socks5", 1086],   // ShadowsocksX-NG (privoxy + ss-local)
  ["http", 1089], ["socks5", 1080],   // Tanpopo / generic trojan
  ["http", 6152], ["socks5", 6153],   // Surge
  ["http", 8888], ["socks5", 1081],   // Quantumult / misc
  ["http", 10809], ["socks5", 10808], // v2rayN / v2rayU
  ["http", 2080], ["socks5", 2080],   // Nekoray / sing-box default
  ["http", 8889], ["socks5", 7897],   // Clash Verge (newer), misc
];
let discoveredProxy = null;       // URL of a proxy verified to reach Copilot
let discoveredProxyAt = 0;        // timestamp of last successful verification

// Open a verified TLS socket to PROBE_HOST through one candidate. Resolves with
// the live socket on success (so the probe doubles as the real connection when
// we want it), or rejects on any failure within PROBE_TIMEOUT.
function probeCandidate(scheme, port) {
  const url = new URL(`${scheme}://127.0.0.1:${port}`);
  return scheme.startsWith("socks")
    ? connectViaSocks5(url, PROBE_HOST, 443, PROBE_TIMEOUT)
    : connectViaProxy(url, PROBE_HOST, 443, PROBE_TIMEOUT);
}

// Find a local proxy that can reach Copilot. Probes all candidates in parallel
// and returns the URL of the first that completes a verified TLS handshake.
// Returns null if none work (caller then surfaces the original direct error).
async function discoverLocalProxy() {
  // Reuse a recently-verified proxy without re-scanning.
  if (discoveredProxy && Date.now() - discoveredProxyAt < 60000) return discoveredProxy;
  const attempts = PROBE_CANDIDATES.map(([scheme, port]) =>
    probeCandidate(scheme, port).then(
      (sock) => { try { sock.destroy(); } catch {} return new URL(`${scheme}://127.0.0.1:${port}`); },
      () => null,
    ));
  const results = await Promise.all(attempts);
  const hit = results.find(Boolean) || null;
  if (hit) { discoveredProxy = hit; discoveredProxyAt = Date.now(); dbg(`[Bridge] Auto-discovered local proxy ${hit.protocol}//${hit.host}`); }
  return hit;
}

// Open a TLS socket to hostname:443 through whatever route works:
//   1. An OS-advertised proxy (HTTP CONNECT or SOCKS5), if any.
//   2. A direct connection (covers TUN-mode and full-tunnel VPNs).
//   3. An auto-discovered local proxy (covers "proxy running but not set as
//      system proxy"), validated against the Copilot API.
// Returns a connected TLS socket, or null to mean "use a plain direct request".
async function connectUpstream(hostname) {
  const proxyUrl = detectSystemProxy();
  if (proxyUrl) {
    const scheme = (proxyUrl.protocol || "").replace(":", "").toLowerCase();
    dbg(`[Bridge] Routing via ${scheme} proxy ${proxyUrl.hostname}:${proxyUrl.port}`);
    if (scheme.startsWith("socks")) return connectViaSocks5(proxyUrl, hostname, 443, 8000);
    return connectViaProxy(proxyUrl, hostname, 443, 8000);
  }

  // No system proxy. Prefer a previously-discovered local proxy if we have one.
  if (discoveredProxy && Date.now() - discoveredProxyAt < 60000) {
    const scheme = discoveredProxy.protocol.replace(":", "");
    try {
      return scheme.startsWith("socks")
        ? await connectViaSocks5(discoveredProxy, hostname, 443, 8000)
        : await connectViaProxy(discoveredProxy, hostname, 443, 8000);
    } catch { discoveredProxy = null; } // stale → fall through to re-probe
  }

  // Try a direct connection first (TUN / full-tunnel VPN succeed here).
  try {
    const direct = await directTlsConnect(hostname, 2500);
    return direct;
  } catch (e) {
    // Direct failed — maybe a proxy is running but not set as system proxy.
    const found = await discoverLocalProxy();
    if (!found) throw e; // nothing works; surface the original direct error
    const scheme = found.protocol.replace(":", "");
    return scheme.startsWith("socks")
      ? connectViaSocks5(found, hostname, 443, 8000)
      : connectViaProxy(found, hostname, 443, 8000);
  }
}

// Plain direct TLS connection with a bounded handshake timeout.
function directTlsConnect(hostname, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const s = tls.connect({ host: hostname, port: 443, servername: hostname });
    const timer = timeoutMs ? setTimeout(() => { if (!settled) { settled = true; try { s.destroy(); } catch {} reject(new Error("direct timeout")); } }, timeoutMs) : null;
    s.on("secureConnect", () => { if (settled) return; settled = true; if (timer) clearTimeout(timer); resolve(s); });
    s.on("error", (e) => { if (settled) return; settled = true; if (timer) clearTimeout(timer); reject(e); });
  });
}

// Issue an HTTPS request, tunneling through the system proxy if one is set.
// Returns a Promise<ClientRequest> because proxy CONNECT is async.
async function upstreamHttpsRequest(options, onResponse) {
  const socket = await connectUpstream(options.hostname);
  if (!socket) return https.request(options, onResponse);
  // A long streaming turn can idle for tens of seconds while the model "thinks"
  // with no bytes flowing. On our self-managed upstream socket Node applies no
  // idle timeout and no TCP keep-alive by default, so a NAT / proxy / OS can
  // silently drop the connection mid-response — which the client then reports as
  // "Connection closed mid-response". Enable keep-alive probes and pin the idle
  // timeout to "never" so the socket stays healthy across quiet stretches.
  // (node22's socket defaults differ from node18/20, which is why this only
  // started biting on the Windows build.)
  try { socket.setKeepAlive(true, 15000); socket.setTimeout(0); } catch {}
  // When we supply our own pre-tunneled socket via createConnection, Node no
  // longer infers the port, so it would emit a "Host: <host>:80" header that
  // some origins (e.g. GitHub) reject with 400. Pin port + servername so the
  // generated Host header and SNI are correct.
  return https.request({ port: 443, servername: options.hostname, ...options, createConnection: () => socket }, onResponse);
}

// ─── Assets ────────────────────────────────────────────────────────────────
let SEA = null;
try { const s = require("node:sea"); if (s.isSea()) SEA = s; } catch {}

function getAsset(name) {
  if (SEA) return Buffer.from(SEA.getAsset(name));
  return fs.readFileSync(path.join(__dirname, "assets", name));
}
function getAssetText(name) {
  if (SEA) return SEA.getAsset(name, "utf-8");
  return fs.readFileSync(path.join(__dirname, "assets", name), "utf-8");
}

// No longer templated: the UI used to print the port numbers in a config panel,
// but the proxy address is written straight into the Codex configuration,
// so showing them was asking the reader to check work already done for them.
const HTML = getAssetText("ui.html");

// ─── Codex config paths ────────────────────────────────────────────────────
// Codex supports relocating its home directory. Honor that before falling back
// to the conventional ~/.codex path so TokenX config reaches the same install
// the user is actually running.
const CODEX_DIR = path.resolve(
  process.env.CODEX_HOME || path.join(process.env.HOME || process.env.USERPROFILE, ".codex"),
);
const CODEX_AUTH = path.join(CODEX_DIR, "auth.json");
const CODEX_CONFIG = path.join(CODEX_DIR, "config.toml");
const CODEX_MODEL_CATALOG = getTokenXModelCatalogPath();
let codexModelSessionStarted = false;
let codexModelSessionAwaitingClient = false;
let codexModelSessionRequest = null;
let codexModelSessionGeneration = 0;
let codexConfigGeneration = 0;
let codexBundledCatalog = { models: [] };
function currentCodexAccount() {
  const session = licenseClient.session;
  return session ? JSON.stringify({ serviceUrl: licenseClient.serviceUrl, licenseId: session.licenseId,
    modelCatalogScope: licenseClient.modelCatalogScope }) : null;
}
const requestCodexProbe = createCodexProbeTransport({
  request: upstreamHttpsRequest, token: ensureCopilotToken, hostname: COPILOT_API,
  invalidateToken: () => { copilotToken = null; copilotTokenExpiry = 0; },
  isAuthFailure: isAuthFailureBody,
});
const codexCapabilities = new CodexModelCapabilities({
  probe: (model, native) => probeCodexModel(model, native, requestCodexProbe),
  cachePath: path.join(path.dirname(CODEX_MODEL_CATALOG), "codex-model-capabilities.json"),
  onChange: () => {
    if (licenseClient.isAuthorized() && codexEnabled) {
      try { publishCodexModelCatalog(); }
      catch (error) { dbg("[Codex] capability catalog publish failed:", error.message); }
    }
  },
});

const codexClientWatcher = new CodexClientLifecycle({
  onStart: ({ initial }) => {
    // The first request can arrive before the first process snapshot. Treat
    // those as one startup, not two paid validation rounds.
    if (codexModelSessionStarted && (initial || codexModelSessionAwaitingClient)) {
      codexModelSessionAwaitingClient = false;
      return;
    }
    if (licenseClient.isAuthorized() && codexEnabled) return beginCodexModelSession();
  },
  onStop: () => {
    codexModelSessionGeneration++;
    codexModelSessionStarted = false;
    codexModelSessionAwaitingClient = false;
    codexModelSessionRequest = null;
    codexCapabilities.pause();
  },
  onError: error => dbg("[Codex] local client detection failed:", error.message),
});

function writeTextAtomic(filePath, contents, mode) {
  const tempPath = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`,
  );
  try {
    fs.writeFileSync(tempPath, contents, {
      encoding: "utf8",
      flag: "wx",
      ...(mode === undefined ? {} : { mode }),
    });
    fs.renameSync(tempPath, filePath);
  } catch (error) {
    try { fs.unlinkSync(tempPath); } catch {}
    throw error;
  }
}

function readCodexModelCatalog() {
  try {
    const catalog = JSON.parse(fs.readFileSync(CODEX_MODEL_CATALOG, "utf8"));
    if (!catalog || !Array.isArray(catalog.models)) return null;
    // Codex requires a non-empty on-disk catalog. Its disabled storage sentinel
    // represents an empty picker and must never appear in the models endpoint.
    return { ...catalog, models: catalog.models.filter(model => model.slug !== EMPTY_CATALOG_MODEL_ID) };
  } catch {
    return null;
  }
}

function beginCodexModelSession({ awaitingClient = false } = {}) {
  const generation = ++codexModelSessionGeneration;
  codexModelSessionStarted = true;
  codexModelSessionAwaitingClient = awaitingClient;
  codexCapabilities.pause();
  const request = refreshCodexModelCatalog({ force: true, revalidate: true,
    sessionGeneration: generation }).finally(() => {
    if (codexModelSessionRequest === request) codexModelSessionRequest = null;
  });
  codexModelSessionRequest = request;
  return request;
}

function ensureCodexModelSession() {
  if (!codexModelSessionStarted) return beginCodexModelSession({ awaitingClient: true });
  return codexModelSessionRequest || Promise.resolve();
}

async function refreshCodexModelCatalog(options = {}) {
  const account = currentCodexAccount();
  const licenseGeneration = licenseClient.generation;
  if (!account || !licenseClient.isAuthorized() || !codexEnabled) {
    return { catalogPath: CODEX_MODEL_CATALOG, catalog: { models: [] } };
  }
  codexCapabilities.setAccount(account);
  codexCapabilities.resume();
  let copilotModels;
  try {
    copilotModels = Object.hasOwn(options, "copilotModels")
      ? options.copilotModels : await getCopilotModelsRaw({ force: !!options.force });
  } catch (error) {
    dbg("[Codex] model discovery unavailable; retaining the last verified snapshot:", error.message);
  }
  if (currentCodexAccount() !== account || licenseClient.generation !== licenseGeneration || !licenseClient.isAuthorized() || !codexEnabled || (options.sessionGeneration !== undefined &&
      options.sessionGeneration !== codexModelSessionGeneration)) {
    return { catalogPath: CODEX_MODEL_CATALOG, catalog: { models: [] } };
  }
  try {
    // Re-read native capabilities independently of the Copilot catalog. No
    // model-name table or rebuild is needed for a new native model/Ultra mode.
    codexBundledCatalog = loadBundledCodexModelCatalog({ timeout: 5000 });
  } catch (error) {
    dbg("[Codex] native capability refresh unavailable:", error.message);
  }
  if (copilotModels !== undefined) codexCapabilities.update(copilotModels, codexBundledCatalog, {
    revalidate: !!options.revalidate,
  });
  return publishCodexModelCatalog();
}

function publishCodexModelCatalog() {
  const before = readCodexModelCatalog();
  const catalog = codexCapabilities.hasSnapshot
    ? buildTokenXModelCatalog(codexBundledCatalog, codexCapabilities.models())
    : migrateLegacyTokenXModelCatalog(before, id => codexCapabilities.wasVerified(id));
  writeModelCatalogAtomic(CODEX_MODEL_CATALOG, catalog);
  const result = { catalogPath: CODEX_MODEL_CATALOG, catalog };
  const changed = JSON.stringify(before) !== JSON.stringify(catalog);
  if (changed) {
    log(`[Codex] live models: ${result.catalog.models.map(model => model.slug).join(", ")}`);
    // The native app server reads model_catalog_json only at process start.
    // Rewriting config.toml (even with new contents) does not refresh model/list.
    // Keep the file ready for the next launch instead of sending fake nudges.
  }
  return { ...result, changed };
}

function stopCodexClientWatch() {
  codexClientWatcher.stop();
  resetCodexModelSession();
}

function resetCodexModelSession() {
  codexModelSessionGeneration++;
  codexModelSessionStarted = false;
  codexModelSessionAwaitingClient = false;
  codexModelSessionRequest = null;
  codexCapabilities.pause();
}

function startCodexClientWatch() {
  // Polling here inspects local process IDs only. Remote discovery and real
  // inference checks are triggered by a new client process, never a clock.
  void codexClientWatcher.start();
}

async function writeCodexConfig() {
  // A rejected preference must also invalidate an older in-flight setup.
  const configurationGeneration = ++codexConfigGeneration;
  const chatgptAuth = readCodexNativeAuthPreference();
  const account = currentCodexAccount();
  const licenseGeneration = licenseClient.generation;
  fs.mkdirSync(CODEX_DIR, { recursive: true });

  if (!chatgptAuth) {
    const authExists = fs.existsSync(CODEX_AUTH);
    const authSource = authExists ? fs.readFileSync(CODEX_AUTH, "utf-8") : "";
    if (authExists && !isTokenXManagedAuth(authSource)) {
      writeTextAtomic(CODEX_AUTH + ".bak", authSource, 0o600);
    }
  }

  const configExists = fs.existsSync(CODEX_CONFIG);
  const backupPath = CODEX_CONFIG + ".bak";
  const backupExists = fs.existsSync(backupPath);
  let src = "";
  if (configExists) src = fs.readFileSync(CODEX_CONFIG, "utf-8");
  // Capture provider compatibility evidence before refreshing or cleaning the
  // restoration baseline. An upgrade may already have replaced the live ID.
  const compatibilitySources = [src];
  if (backupExists) compatibilitySources.push(fs.readFileSync(backupPath, "utf-8"));
  // Refresh the baseline whenever the live file belongs to the user (or
  // another tool), rather than trusting an old .bak that TokenX may itself
  // have created in a previous version.
  if (configExists && !isTokenXManagedConfig(src)) {
    writeTextAtomic(backupPath, src);
  } else if (!configExists && backupExists) {
    const candidate = fs.readFileSync(backupPath, "utf-8");
    src = isTokenXManagedConfig(candidate)
      ? restoreCodexConfigContents(candidate, "", { modelCatalogPath: CODEX_MODEL_CATALOG })
      : candidate;
  }

  let modelCatalogPath = "";
  try {
    codexCapabilities.setAccount(account);
    let prepared = publishCodexModelCatalog();
    if (!prepared.catalog.models.length) {
      // First install / account switch: prepare an actual verified directory
      // before injecting its path. The watcher adopts this same startup round.
      await ensureCodexModelSession();
      await codexCapabilities.idle();
      prepared = publishCodexModelCatalog();
    }
    modelCatalogPath = prepared.catalogPath;
  } catch (error) {
    dbg("[Bridge] model catalog write failed:", error.message);
  }

  if (currentCodexAccount() !== account || licenseClient.generation !== licenseGeneration ||
      configurationGeneration !== codexConfigGeneration || !licenseClient.isAuthorized() || !codexEnabled) return;
  // First-time validation can take a while; preserve any user edits made while
  // it was running instead of injecting into the pre-validation file contents.
  if (fs.existsSync(CODEX_CONFIG)) {
    src = fs.readFileSync(CODEX_CONFIG, "utf8");
    if (!isTokenXManagedConfig(src)) writeTextAtomic(backupPath, src);
  }
  if (chatgptAuth) {
    // Native account mode is the installation default. Upgrade only the exact
    // placeholder written by older releases, after activation is revalidated.
    migrateNativeAuth({ authPath: CODEX_AUTH, fs, writeTextAtomic });
  } else {
    if (fs.existsSync(CODEX_AUTH)) {
      const currentAuth = fs.readFileSync(CODEX_AUTH, "utf8");
      if (!isTokenXManagedAuth(currentAuth)) writeTextAtomic(CODEX_AUTH + ".bak", currentAuth, 0o600);
    }
    writeTextAtomic(
      CODEX_AUTH,
      `${JSON.stringify({ OPENAI_API_KEY: "PROXY_MANAGED" }, null, 2)}\n`,
      0o600,
    );
  }

  // The live file may have been edited since the backup was created. Always
  // merge from it first; the backup is only the restoration baseline.
  writeTextAtomic(
    CODEX_CONFIG,
    injectCodexConfig(src, PROXY_PORT, {
      platform: process.platform, modelCatalogPath, compatibilitySources, chatgptAuth,
      imageMcp: typeof codexImageMcpLaunchConfig === "function" ? codexImageMcpLaunchConfig() : null,
      // The authenticated grant supplies historical IDs even after a clean
      // upgrade removed every old local definition. It never supplies URLs,
      // credentials or arbitrary TOML; the injector validates IDs and preserves
      // any conflicting provider owned by the user or another application.
      compatibilityProviderIds: licenseClient.grant?.codexProviderIds,
    }),
  );

  if (process.platform === "win32") {
    try { windowsEnvironment.enable(); }
    catch {
      // A failed proxy-bypass setup must not leave a partially enabled bridge.
      // Credentials come from the Windows provider, not process environment.
      restoreCodexConfig();
      codexEnabled = false;
      saveSession();
      throw Object.assign(new Error("codex_environment_unavailable"), { code: "codex_environment_unavailable" });
    }
  } else if (process.platform === "darwin") {
    if (!chatgptAuth) {
      try { execSync("launchctl setenv OPENAI_API_KEY PROXY_MANAGED", { stdio: "ignore" }); } catch {}
      try { execSync(`launchctl setenv OPENAI_BASE_URL http://127.0.0.1:${PROXY_PORT}/v1`, { stdio: "ignore" }); } catch {}
    }
    // CRITICAL: Codex's Rust HTTP client honours system proxy. If user has a system
    // HTTP proxy (Clash etc.) at 127.0.0.1:1089, codex's request to our local 18921
    // would be intercepted by the proxy and silently dropped. Bypass for loopback.
    try { execSync(`launchctl setenv NO_PROXY "127.0.0.1,localhost"`, { stdio: "ignore" }); } catch {}
    try { execSync(`launchctl setenv no_proxy "127.0.0.1,localhost"`, { stdio: "ignore" }); } catch {}
  }
  startCodexClientWatch();
  activationConfigured = true;
  log("[Bridge] Codex config injected");
}

// Remove only what writeCodexConfig() injected, leaving every other section
// intact. Deleting the whole file (the old behaviour when no .bak existed) took
// the user's notify/marketplaces/plugins config with it.
function stripInjectedCodexConfig(backupSource = "", restoreEmptyFile = false) {
  try {
    const src = fs.readFileSync(CODEX_CONFIG, "utf-8");
    const out = restoreCodexConfigContents(src, backupSource, {
      modelCatalogPath: CODEX_MODEL_CATALOG,
    });
    if (out || restoreEmptyFile) writeTextAtomic(CODEX_CONFIG, out);
    else fs.unlinkSync(CODEX_CONFIG);   // nothing of the user's left
    return true;
  } catch (e) {
    dbg("[Bridge] strip codex config failed:", e.message);
    return false;
  }
}

function restoreCodexConfig() {
  const chatgptAuth = readCodexNativeAuthPreference();
  codexConfigGeneration++;
  stopCodexClientWatch();
  // TokenX owns its model route, not the native ChatGPT account session.
  if (!chatgptAuth) {
    const authBackupPath = CODEX_AUTH + ".bak";
    const authBackupExists = fs.existsSync(authBackupPath);
    let authRestored = false;
    try {
      const liveExists = fs.existsSync(CODEX_AUTH);
      const liveSource = liveExists ? fs.readFileSync(CODEX_AUTH, "utf-8") : "";
      const backupSource = authBackupExists ? fs.readFileSync(authBackupPath, "utf-8") : "";
      const liveIsManaged = liveExists && isTokenXManagedAuth(liveSource);
      const backupIsUsable = authBackupExists && !isTokenXManagedAuth(backupSource);

      if (backupIsUsable && (!liveExists || liveIsManaged)) {
        writeTextAtomic(CODEX_AUTH, backupSource, 0o600);
      } else if (liveIsManaged) {
        fs.unlinkSync(CODEX_AUTH);
      }
      authRestored = true;
    } catch (e) {
      dbg("[Bridge] restore codex auth failed:", e.message);
    }
    if (authRestored && authBackupExists) {
      try { fs.unlinkSync(authBackupPath); } catch (e) { dbg("[Bridge] remove codex auth backup failed:", e.message); }
    }
  }

  const backupPath = CODEX_CONFIG + ".bak";
  const backupExists = fs.existsSync(backupPath);
  let configRestored = false;
  try {
    const backupSource = backupExists ? fs.readFileSync(backupPath, "utf-8") : "";
    const backupIsUsable = backupExists && !isTokenXManagedConfig(backupSource);
    if (fs.existsSync(CODEX_CONFIG)) {
      configRestored = stripInjectedCodexConfig(backupSource, backupIsUsable && backupSource === "");
    } else {
      const recovered = backupIsUsable
        ? backupSource
        : (backupExists
          ? restoreCodexConfigContents(backupSource, "", { modelCatalogPath: CODEX_MODEL_CATALOG })
          : "");
      if (recovered) writeTextAtomic(CODEX_CONFIG, recovered);
      configRestored = true;
    }
  } catch (e) {
    dbg("[Bridge] restore codex config failed:", e.message);
  }
  if (configRestored && backupExists) {
    try { fs.unlinkSync(backupPath); } catch (e) { dbg("[Bridge] remove codex config backup failed:", e.message); }
  }

  if (process.platform === "win32") {
    try { windowsEnvironment.restore(); } catch { dbg("[Bridge] Windows environment restoration unavailable"); }
  } else if (!chatgptAuth && process.platform === "darwin") {
    try { execSync("launchctl unsetenv OPENAI_API_KEY", { stdio: "ignore" }); } catch {}
    try { execSync("launchctl unsetenv OPENAI_BASE_URL", { stdio: "ignore" }); } catch {}
  }
  activationConfigured = false;
  log("[Bridge] Codex config restored");
}

// ─── Device-bound activation and session preferences ────────────────────────
// External application credentials are never imported into the licensing service.
const TOKENX_DIR = path.join(process.env.HOME || process.env.USERPROFILE, ".tokenx");
const SESSION_FILE = path.join(TOKENX_DIR, "session.json");
const CODEX_NATIVE_AUTH_PREFERENCE = path.join(TOKENX_DIR, "codex-native-auth.json");
function readCodexNativeAuthPreference() {
  let source;
  try { source = fs.readFileSync(CODEX_NATIVE_AUTH_PREFERENCE, "utf8"); }
  catch (error) {
    if (error.code === "ENOENT") return true;
    throw error;
  }
  return parseCodexNativeAuthPreference(source);
}
const proxyDiagnostics = createProxyDiagnostics({ directory: path.join(TOKENX_DIR, "diagnostics"), version: APP_VERSION });
let codexEnabled = false, copilotToken = null, copilotTokenExpiry = 0;
let lastAuthError = null;
let activationConfigured = false;
let resumeClaude = false;
let resumeGrok = false;
let licenseServiceUrl = "";
let previousLicenseServiceUrls = [];
try {
  const serviceConfig = JSON.parse(getAssetText("service-config.json"));
  licenseServiceUrl = serviceConfig.licenseServiceUrl || "";
  previousLicenseServiceUrls = serviceConfig.previousLicenseServiceUrls || [];
} catch {}
const deviceIdentity = createDeviceIdentity();
const licenseClient = new LicenseClient({
  serviceUrl: licenseServiceUrl,
  previousServiceUrls: previousLicenseServiceUrls,
  device: deviceIdentity,
  onServicesChanged: enforceServiceSelection,
  onModelCatalogScopeChanged: () => clearCopilotModelCache({ sourceChanged: true }),
  transport: async (url, body) => {
    const target = new URL(url);
    return httpsRequest({ hostname: target.hostname, port: target.port || 443, path: target.pathname,
      method: "POST", headers: { "Content-Type": "application/json" } }, JSON.stringify(body));
  },
  onInvalid: code => {
    resumeClaude = false;
    resumeGrok = false;
    stopGrokLocally();
    stopClaudeLocally();
    stopCodexRequests();
    lastAuthError = code;
    copilotToken = null; copilotTokenExpiry = 0;
    if (codexEnabled || activationConfigured) restoreCodexConfig();
    codexEnabled = false;
    clearCopilotModelCache();
    saveSession();
  },
});
const activeCodexRequests = new Set();
let usageDeadlineTimer = null;
function stopCodexRequests() {
  for (const request of activeCodexRequests) { try { request.destroy(); } catch {} }
  activeCodexRequests.clear();
}
function enforceUsageAccess() {
  // Credit costs arrive when a response finishes. Let accepted in-flight work
  // finish and report its usage; only new requests are blocked by that quota.
  if (licenseClient.isLimited?.() && !licenseClient.isCreditLimited?.() && !licenseClient.isAuthorized()) {
    stopCodexRequests();
    claudeBridge.interrupt();
    grokBridge.interrupt();
  }
}
function scheduleUsageDeadline() {
  if (usageDeadlineTimer) clearTimeout(usageDeadlineTimer);
  usageDeadlineTimer = null;
  enforceUsageAccess();
  if (!anyServiceEnabled() || !licenseClient.isLimited?.() || licenseClient.isCreditLimited?.() || !licenseClient.isAuthorized()) return;
  const delay = Math.max(1, Math.ceil((licenseClient.usageDeadline - licenseClient.monotonic()) * 1000));
  usageDeadlineTimer = setTimeout(enforceUsageAccess, delay);
  usageDeadlineTimer.unref?.();
}
const usageReporter = new UsageReporter({ client: licenseClient, device: deviceIdentity,
  onError: () => { enforceUsageAccess(); } });
const aiCreditReporter = new AiCreditReporter({ client: licenseClient, device: deviceIdentity,
  directory: path.join(TOKENX_DIR, "ai-usage"),
  clock: () => licenseClient.serverNow(),
  onError: code => { dbg(`[AI credits] ${code}`); } });
const claudeSettings = createClaudeSettings({home: path.dirname(TOKENX_DIR), stateDir: TOKENX_DIR,
  platform: process.platform, env: process.env});
const claudeBridge = createClaudeBridge({
  client: licenseClient, reporter: aiCreditReporter, settings: claudeSettings, version: APP_VERSION,
  syncUsage, persist: saveSession, createServer: handler => http.createServer(handler),
  catalogToken: async () => {
    // A catalog GET does not perform inference. Allow a pending usage ACK to
    // settle before evaluating a credit-limited session for model discovery.
    if (licenseClient.isCreditLimited() && aiCreditReporter.accessBlocked()) await aiCreditReporter.flush({force:true});
    return tokenForBridge('claude');
  },
  fetchCatalog: async (token, identityHeaders) => {
    const response = await requestCopilotModels(token, identityHeaders);
    if (response.status !== 200) {
      throw Object.assign(new Error('Claude catalog unavailable'),{code:'claude_models_unavailable',status:response.status});
    }
    const catalog = JSON.parse(response.raw);
    if (!Array.isArray(catalog?.data)) throw Object.assign(new Error('Invalid Claude catalog'),{code:'claude_models_unavailable'});
    return catalog.data;
  },
  modelToken: () => tokenForBridge('claude'),
  invalidateToken: rejected => { if (copilotToken === rejected) { copilotToken = null; copilotTokenExpiry = 0; } },
  request: upstreamHttpsRequest, isAuthFailure: isAuthFailureBody,
});
const grokBridge = createGrokBridge({
  client: licenseClient, reporter: aiCreditReporter, stateDir: TOKENX_DIR,
  userHome: path.dirname(TOKENX_DIR), platform: process.platform, version: APP_VERSION,
  syncUsage, persist: saveSession, createServer: handler => http.createServer(handler),
  catalogToken: async () => {
    if (licenseClient.isCreditLimited() && aiCreditReporter.accessBlocked()) await aiCreditReporter.flush({force:true});
    return tokenForBridge('grok');
  },
  fetchCatalog: async (token, identityHeaders) => {
    const response = await requestCopilotModels(token, identityHeaders);
    if (response.status !== 200) throw Object.assign(new Error('Grok catalog unavailable'),
      {code:'catalog_unavailable',status:response.status});
    const catalog = JSON.parse(response.raw);
    if (!Array.isArray(catalog?.data)) throw Object.assign(new Error('Invalid Grok catalog'),{code:'catalog_unavailable'});
    return catalog.data;
  },
  modelToken: () => tokenForBridge('grok'),
  invalidateToken: rejected => { if (copilotToken === rejected) { copilotToken = null; copilotTokenExpiry = 0; } },
  request: upstreamHttpsRequest, isAuthFailure: isAuthFailureBody,
});
function stopGrokLocally() {
  try { grokBridge.stop(); }
  catch (error) { dbg('[Grok] stop failed:',error.code); }
}
function stopClaudeLocally() {
  try { claudeBridge.stop(); }
  catch (error) { dbg('[Claude] profile restore failed:', error.code); }
}
function anyServiceEnabled() {
  return (codexEnabled && licenseClient.allowsService('codex')) ||
    (claudeBridge.enabled() && licenseClient.allowsService('claude')) ||
    (grokBridge.enabled() && licenseClient.allowsService('grok'));
}
function enforceServiceSelection(services) {
  let changed = false;
  if (!services.grok && (grokBridge.enabled() || resumeGrok)) {
    resumeGrok = false;
    stopGrokLocally();
    changed = true;
  }
  if (!services.claude && (claudeBridge.enabled() || resumeClaude)) {
    resumeClaude = false;
    stopClaudeLocally();
    changed = true;
  }
  if (!services.codex && (codexEnabled || activationConfigured)) {
    codexEnabled = false;
    stopCodexRequests();
    clearCopilotModelCache();
    try { restoreCodexConfig(); } catch { lastAuthError = 'codex_configuration_unavailable'; }
    changed = true;
  }
  if (changed) {
    saveSession();
    // A usage ACK can invoke this callback while its report is still queued.
    void syncUsage().catch(() => {});
  }
}
const clientInbox = new ClientInbox({ client: licenseClient, device: deviceIdentity,
  transport: async (url, body) => {
    const target = new URL(url);
    return httpsRequest({ hostname: target.hostname, port: target.port || 443, path: target.pathname,
      method: "POST", headers: { "Content-Type": "application/json" } }, JSON.stringify(body), 1024 * 1024);
  } });
let updateKeys = {};
try { updateKeys = JSON.parse(getAssetText("update-config.json")).keys || {}; } catch {}
const appUpdater = new AppUpdater({ currentVersion: APP_VERSION, serviceUrl: licenseServiceUrl,
  keys: updateKeys, packaged: !!process.pkg, execPath: process.execPath,
  parentPid: process.ppid, healthPort: UI_PORT,
  fetchRelease: async () => {
    const target = new URL('/v1/releases/latest', licenseServiceUrl);
    const result = await httpsRequest({ hostname: target.hostname, port: target.port || 443,
      path: target.pathname, method: "GET", headers: { Accept: "application/json" } });
    if (result.status !== 200) throw Object.assign(new Error('update_check_failed'), { code:'update_check_failed' });
    return result.body;
  } });
async function applyCodexEnabled(enabled) {
  if (enabled && !licenseClient.allowsService('codex')) {
    throw Object.assign(new Error('service_not_enabled'), {code:'service_not_enabled'});
  }
  const generation = licenseClient.generation;
  const licenseId = licenseClient.session?.licenseId;
  try {
    codexEnabled = enabled;
    if (!enabled) {
      stopCodexRequests();
      // Local stop is immediate; a network report must not prevent turning off.
      void syncUsage().catch(() => {});
      scheduleUsageDeadline();
      restoreCodexConfig();
    } else {
      await syncUsage();
      if (generation !== licenseClient.generation || licenseId !== licenseClient.session?.licenseId) {
        throw Object.assign(new Error("operation_cancelled"), { code: "operation_cancelled" });
      }
      await writeCodexConfig();
    }
    if (generation !== licenseClient.generation || licenseId !== licenseClient.session?.licenseId) {
      throw Object.assign(new Error("operation_cancelled"), { code: "operation_cancelled" });
    }
    saveSession();
    lastAuthError = null;
  } catch (error) {
    // A late action from an old activation cannot undo a newer account state.
    if (generation !== licenseClient.generation || licenseId !== licenseClient.session?.licenseId) {
      throw Object.assign(new Error("operation_cancelled"), { code: "operation_cancelled" });
    }
    lastAuthError = error.code === "codex_environment_unavailable"
      ? error.code : "codex_configuration_unavailable";
    codexEnabled = false;
    stopCodexRequests();
    try { void syncUsage().catch(() => {}); } catch {}
    try { restoreCodexConfig(); } catch {}
    try { saveSession(); } catch {}
    throw Object.assign(new Error(lastAuthError), { code: lastAuthError });
  }
}
const preferenceContext = {
  captureContext: () => ({ generation: licenseClient.generation, licenseId: licenseClient.session?.licenseId }),
  validate: context => {
    if (context.generation !== licenseClient.generation || context.licenseId !== licenseClient.session?.licenseId) {
      throw Object.assign(new Error("operation_cancelled"), { code: "operation_cancelled" });
    }
    if (!licenseClient.hasSession()) throw Object.assign(new Error("not_connected"), { code: "not_connected" });
    if (shuttingDown) throw Object.assign(new Error("operation_cancelled"), { code: "operation_cancelled" });
  },
};
const codexControl = createCodexPreferenceController({
  ...preferenceContext, getEnabled: () => codexEnabled, applyEnabled: applyCodexEnabled,
});
const claudeControl = createCodexPreferenceController({
  ...preferenceContext, preference:'claudeEnabled', getEnabled:claudeBridge.enabled,
  applyEnabled: value => { resumeClaude = false; return claudeBridge.applyEnabled(value); },
});
const grokControl = createCodexPreferenceController({
  ...preferenceContext, preference:'grokEnabled', getEnabled:grokBridge.enabled,
  applyEnabled: value => { resumeGrok = false; return grokBridge.applyEnabled(value); },
});
const clientControl = createClientControl({ inbox: clientInbox, updater: appUpdater,
  diagnostics: proxyDiagnostics, codexControl, claudeControl, grokControl, port: UI_PORT, onInstallReady: () => shutdown() });
const codexDesktopLauncher = createCodexDesktopLauncher({ platform: process.platform,
  codexHome: CODEX_DIR, nativeAccount: readCodexNativeAuthPreference });
const codexOpenHandler = createCodexOpenHandler({ launcher: codexDesktopLauncher, port: UI_PORT,
  // Opening the desktop never grants model access. Once configured, transient
  // verification pauses can still allow opening its history; inference keeps
  // using the existing license and quota checks.
  ready: () => licenseClient.hasSession() && licenseClient.allowsService('codex') && codexEnabled && activationConfigured && !shuttingDown });
const claudeDesktopLauncher = createClaudeDesktopLauncher({platform:process.platform});
const claudeOpenHandler = createDesktopOpenHandler({
  route:'/api/claude/open',launcher:claudeDesktopLauncher,port:UI_PORT,safeErrors:CLAUDE_LAUNCH_ERRORS,
  ready:()=>licenseClient.hasSession() && licenseClient.allowsService('claude') && !shuttingDown,
});
const grokOpenHandler = createDesktopOpenHandler({
  route:'/api/grok/open',launcher:grokBridge.launcher,port:UI_PORT,safeErrors:GROK_LAUNCH_ERRORS,
  ready:()=>licenseClient.hasSession() && licenseClient.allowsService('grok') && grokBridge.enabled() && !shuttingDown,
});
function syncUsage() {
  return usageReporter.update(anyServiceEnabled()).then(scheduleUsageDeadline);
}

function saveSession() {
  fs.mkdirSync(TOKENX_DIR, { recursive: true });
  // No activation codes, private keys, session credentials or upstream tokens.
  writeTextAtomic(SESSION_FILE, JSON.stringify({ version: 1, codexEnabled,
    ...(claudeBridge.enabled() || resumeClaude ? {claudeEnabled:true} : {}),
    ...(grokBridge.enabled() || resumeGrok ? {grokEnabled:true} : {}) }) + "\n", 0o600);
}
async function loadSession() {
  try {
    let preferences = {};
    if (fs.existsSync(SESSION_FILE)) preferences = JSON.parse(fs.readFileSync(SESSION_FILE, "utf8"));
    stopGrokLocally();
    stopClaudeLocally();
    codexEnabled = preferences.codexEnabled !== false;
    resumeClaude = preferences.claudeEnabled === true;
    resumeGrok = preferences.grokEnabled === true;
    const restored = await licenseClient.restore();
    if (!restored) { codexEnabled = false; resumeClaude = false; resumeGrok = false; return false; }
    enforceServiceSelection(licenseClient.serviceStatus());
    copilotToken = licenseClient.grant.copilotToken;
    copilotTokenExpiry = licenseClient.grant.tokenExpiresAt;
    await syncUsage();
    if (codexEnabled) await writeCodexConfig();
    await resumeClaudeIfRequested();
    await resumeGrokIfRequested();
    return true;
  } catch (error) {
    // Keep device/session credentials during a temporary outage for retry.
    lastAuthError = error.code || "verification_unavailable";
    return false;
  }
}

const serviceTransport = createServiceTransport({
  directConnect: directTlsConnect,
  proxyConnect: async (hostname, timeoutMs) => {
    const proxy = detectSystemProxy() || await discoverLocalProxy();
    if (!proxy) return null;
    return proxy.protocol.startsWith('socks')
      ? connectViaSocks5(proxy, hostname, 443, timeoutMs)
      : connectViaProxy(proxy, hostname, 443, timeoutMs);
  },
  request: (options, receive) => https.request(options, receive),
});
function httpsRequest(options, body, maxResponseBytes = 32768) {
  return serviceTransport(options, body, maxResponseBytes);
}

async function ensureCopilotToken() {
  return tokenForBridge('codex');
}
async function tokenForBridge(service) {
  const enabled = () => service === 'codex' ? codexEnabled : service === 'claude' ? claudeBridge.enabled() : grokBridge.enabled();
  if (!licenseClient.allowsService(service)) throw Object.assign(new Error('service_not_enabled'),{code:'service_not_enabled',status:403});
  if (!enabled()) throw Object.assign(new Error("Bridge not active"), { code: service + "_paused" });
  const generation = licenseClient.generation;
  try { await licenseClient.tick(); }
  catch (error) { if (!(licenseClient.hasAuthorization?.() ?? licenseClient.isAuthorized())) throw error; }
  await syncUsage();
  const force = copilotToken === null && licenseClient.isAuthorized();
  const token = await licenseClient.token({ force, service });
  if (generation !== licenseClient.generation || !enabled() || !licenseClient.allowsService(service)) throw new Error("Activation changed during token refresh");
  if (!licenseClient.isAuthorized()) throw Object.assign(new Error(licenseClient.pauseReason?.() || "verification_unavailable"), { code: licenseClient.pauseReason?.() || "verification_unavailable" });
  if (token !== licenseClient.grant?.copilotToken) {
    throw Object.assign(new Error("A newer grant replaced the upstream credential"), {code: "operation_cancelled"});
  }
  copilotToken = token;
  copilotTokenExpiry = licenseClient.grant?.tokenExpiresAt || 0;
  return copilotToken;
}

async function resumeClaudeIfRequested() {
  if (!resumeClaude || shuttingDown || !licenseClient.allowsService('claude')) return;
  resumeClaude = false;
  try { await claudeControl.setEnabled(true); }
  catch (error) { dbg('[Claude] resume failed:', error.code); }
}
async function resumeGrokIfRequested() {
  if (!resumeGrok || shuttingDown || !licenseClient.allowsService('grok')) return;
  resumeGrok = false;
  try { await grokControl.setEnabled(true); }
  catch (error) { dbg('[Grok] resume failed:',error.code); }
}

// This timer checks local deadlines; it does not call Cloudflare every 30s.
const licenseTimer = setInterval(() => {
  (async () => {
    await licenseClient.tick();
    if (licenseClient.isAuthorized()) {
      lastAuthError = null;
      copilotToken = licenseClient.grant.copilotToken;
      if (codexEnabled && !activationConfigured) await writeCodexConfig();
      await resumeClaudeIfRequested();
      await resumeGrokIfRequested();
    }
  })().catch(error => { lastAuthError = error.code || "verification_unavailable"; }).finally(() => { void syncUsage(); });
}, 30000);
if (typeof licenseTimer.unref === "function") licenseTimer.unref();
// Usage heartbeats and quota deadlines are independent of the long token lease.
// This timer also catches suspend/resume before admitting another model request.
const usageTimer = setInterval(() => {
  enforceUsageAccess();
  if (!shuttingDown) { void syncUsage(); void aiCreditReporter.tick(); }
}, 1000);
usageTimer.unref?.();
const inboxTimer = setInterval(() => { if (!shuttingDown) void clientInbox.tick(); }, 15000);
inboxTimer.unref?.();
const updateTimer = setInterval(() => { if (!shuttingDown) void appUpdater.check().catch(() => {}); }, 6 * 60 * 60 * 1000);
updateTimer.unref?.();

// ─── Copilot model list (cached) ──────────────────────────────────────────
let copilotModelsCache = null;
let copilotModelsCacheAt = 0;
let copilotModelsRequest = null;
const COPILOT_MODELS_TTL = 60 * 1000;
let copilotModelsGeneration = 0;

function clearCopilotModelCache({ sourceChanged = false } = {}) {
  copilotModelsCache = null;
  copilotModelsCacheAt = 0;
  copilotModelsRequest = null;
  copilotModelsGeneration++;
  stopCodexRequests();
  if (sourceChanged) {
    copilotToken = licenseClient.grant?.copilotToken || null;
    copilotTokenExpiry = licenseClient.grant?.tokenExpiresAt || 0;
  }
  // A grant can change sources while the same Codex process stays open. Keep
  // its process watcher and let the next normal model session do validation.
  if (sourceChanged) resetCodexModelSession();
  else stopCodexClientWatch();
  codexCapabilities.setAccount(sourceChanged && codexEnabled && licenseClient.allowsService("codex")
    ? currentCodexAccount() : null);
}

async function requestCopilotModels(token, identityHeaders) {
  return new Promise((resolve, reject) => {
    let settled = false, request, response;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) { request?.destroy(); response?.destroy(); reject(error); }
      else resolve(result);
    };
    const timer = setTimeout(() => finish(new Error("Copilot model discovery timed out")), 20_000);
    (async () => {
      request = await upstreamHttpsRequest({
        hostname: COPILOT_API, path: "/models", method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          ...(identityHeaders || {
            "Editor-Version": "vscode/1.110.1", "Editor-Plugin-Version": "copilot-chat/0.38.2",
            "User-Agent": "GitHubCopilotChat/0.38.2", "Copilot-Integration-Id": "vscode-chat",
            "X-GitHub-Api-Version": "2025-10-01",
          }), Accept: "application/json",
        },
      }, incoming => {
        response = incoming;
        if (settled) { incoming.destroy(); return; }
        const chunks = [];
        let size = 0;
        incoming.on("data", chunk => {
          size += chunk.length;
          if (size > 4 * 1024 * 1024) { finish(new Error("Copilot model catalog exceeds limit")); return; }
          chunks.push(chunk);
        });
        incoming.on("end", () => finish(null, { status: incoming.statusCode,
          raw: Buffer.concat(chunks).toString("utf8") }));
        incoming.on("error", error => finish(error));
        incoming.on("aborted", () => finish(new Error("Copilot model discovery interrupted")));
      });
      request.on("error", error => finish(error));
      if (settled) { request.destroy(); return; }
      request.end();
    })().catch(error => finish(error));
  });
}

async function getCopilotModelsRaw(options = {}) {
  const account = currentCodexAccount();
  if (!account) throw new Error("No active Copilot account for discovery");
  const generation = copilotModelsGeneration;
  const previous = copilotModelsCache?.account === account ? copilotModelsCache.models : null;
  let request = copilotModelsRequest?.account === account ? copilotModelsRequest : null;
  if (!request && !options.force && previous && Date.now() - copilotModelsCacheAt < COPILOT_MODELS_TTL) return previous;
  const current = () => generation === copilotModelsGeneration && currentCodexAccount() === account;
  const assertCurrent = () => {
    if (!current()) throw new Error("Copilot account changed during discovery");
  };
  async function fetchModels() {
    let token = await ensureCopilotToken();
    assertCurrent();
    let response = await requestCopilotModels(token);
    assertCurrent();
    if (response.status === 401 ||
        (response.status === 400 && isAuthFailureBody(response.raw))) {
      if (copilotToken === token) { copilotToken = null; copilotTokenExpiry = 0; }
      token = await ensureCopilotToken();
      assertCurrent();
      response = await requestCopilotModels(token);
      assertCurrent();
    }

    if (response.status !== 200) {
      throw new Error(`Copilot model list returned ${response.status}`);
    }
    let data;
    try {
      data = JSON.parse(response.raw);
    } catch {
      throw new Error("Copilot model list returned invalid JSON");
    }
    if (!data || !Array.isArray(data.data)) {
      throw new Error("Copilot model list did not contain a data array");
    }
    copilotModelsCache = { account, models: data.data };
    copilotModelsCacheAt = Date.now();
    return data.data;
  }
  if (!request) {
    request = { account, promise: fetchModels() };
    copilotModelsRequest = request;
  }

  try {
    const models = await request.promise;
    assertCurrent();
    return models;
  } catch (error) {
    // Only the live fetch is shared. Each caller chooses whether it can
    // accept this account's stale snapshot when that fetch fails.
    if (options.allowStale !== false && previous && current()) {
      dbg("[Models] live refresh failed; using stale cache:", error.message);
      return previous;
    }
    throw error;
  } finally {
    if (copilotModelsRequest === request) copilotModelsRequest = null;
  }
}

// ─── Codex proxy server (OpenAI passthrough) ──────────────────────────────

const codexImageGateway = createCodexImageGateway({
  active: () => !shuttingDown && codexEnabled && licenseClient.hasSession() && licenseClient.allowsService('codex') &&
    JSON.stringify([currentCodexAccount(), licenseClient.generation, codexConfigGeneration, copilotModelsGeneration]),
  activeRequests: activeCodexRequests,
  models: async () => {
    // Let pending charges settle before asking for the catalog credential.
    if (licenseClient.isCreditLimited() && aiCreditReporter.accessBlocked()) {
      await aiCreditReporter.flush({ force: true });
    }
    return getCopilotModelsRaw({ allowStale: false });
  },
  token: async model => {
    // The catalog selects the billable endpoint. Renewal can replace the policy
    // while obtaining the upstream credential, so recheck that revision too.
    const policy = () => [licenseClient.servicesVersion, licenseClient.quota?.settingsVersion, licenseClient.isCreditLimited()].join('/');
    await aiCreditReporter.beforeInference(model, 'codex');
    let checked = policy();
    const bearer = await ensureCopilotToken();
    while (checked !== policy()) {
      checked = policy();
      await aiCreditReporter.beforeInference(model, 'codex');
    }
    return bearer;
  },
  invalidateToken: rejected => {
    if (copilotToken === rejected) { copilotToken = null; copilotTokenExpiry = 0; }
  },
  captureUsage: () => {
    const identity = aiCreditReporter.capture();
    const reportModalities = licenseClient.grant?.imageUsageReporting === 1;
    return record => {
      // Older servers validate a strict four-counter schema. Freeze the wire
      // format before queuing so retries keep the same signed batch contents.
      if (!reportModalities) {
        const { imageInputTokens, cachedImageInputTokens, ...aggregate } = record;
        aiCreditReporter.record(identity, aggregate);
      } else {
        aiCreditReporter.record(identity, record);
      }
    };
  },
  clock: () => licenseClient.serverNow(),
  hostname: COPILOT_API,
  request: upstreamHttpsRequest,
  isAuthFailure: isAuthFailureBody,
});

// Copilot signals a dead/expired token in two different ways: HTTP 401, or HTTP
// 400 whose body says the key is invalid. Only the latter is ambiguous — plenty
// of legitimate client errors are also 400 (bad model id, invalid
// reasoning.effort, oversized payload). Retrying THOSE is pure waste: it burns a
// token mint, re-uploads the entire body, doubles the latency, and can bury the
// real error message. So the 400-retry is gated on the body actually looking
// like an auth failure.
function isAuthFailureBody(body) {
  if (!body) return false;
  const s = String(body).toLowerCase();
  return s.includes("not a valid api key")
    || s.includes("authorization header is badly formatted")
    || s.includes("invalid api key")
    || s.includes("bad credentials")
    || s.includes("token expired")
    || s.includes("unauthorized");
}

const proxy = http.createServer(async (req, res) => {
  if (licenseClient.hasSession() && !licenseClient.allowsService('codex')) {
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "service_not_enabled" }));
    return;
  }
  if (!licenseClient.hasSession() || !codexEnabled) {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Codex bridge not active" }));
    return;
  }
  // Each local service admits only its own protocol. A messages call belongs
  // to the authenticated Claude gateway and its separate service entitlement.
  const route = req.url.split('?',1)[0];
  if (imageEndpointForPath(route)) {
    const port = req.socket.localPort;
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    if (!hosts.includes(req.headers.host) || req.headers.origin && !hosts.some(host => req.headers.origin === 'http://' + host) ||
        req.headers['sec-fetch-site'] === 'cross-site') {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'invalid_origin' }));
      return;
    }
    await codexImageGateway(req, res);
    return;
  }
  if (!(req.method === 'GET' && route === '/v1/models') &&
      !(req.method === 'POST' && /^\/(?:v1\/)?(?:responses(?:\/compact)?|chat\/completions)$/.test(route))) {
    const badCreditRoute = licenseClient.isCreditLimited?.() && req.method === 'POST';
    res.writeHead(badCreditRoute ? 400 : 404, {'Content-Type':'application/json'});
    res.end(JSON.stringify({error:badCreditRoute ? 'unsupported_credit_request' : 'route_unavailable'}));
    return;
  }
  try { if (!licenseClient.isCreditLimited?.()) await ensureCopilotToken(); }
  catch (error) { res.writeHead(503, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: error.code || "verification_unavailable" })); return; }
  // The API and native picker share the verified startup snapshot. Repeated
  // list reads do not trigger additional discovery or paid validation probes.
  if (req.method === "GET" && (req.url === "/v1/models" || req.url.startsWith("/v1/models?"))) {
    try {
      await ensureCodexModelSession();
    } catch (error) {
      dbg("[Codex] GET /v1/models refresh failed:", error.message);
    }
    // This is the same verified registry used to write the native picker.
    // Disk files from older versions/accounts never bypass online validation.
    const models = codexCapabilities.models().filter(model => !model.id.endsWith("-fast"));
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      object: "list",
      data: models.map(model => ({
        id: model.id,
        object: "model",
        created: Number(model.created) || 0,
        owned_by: String(model.vendor || "copilot").toLowerCase().replace(/\s+/g, "-"),
      })),
    }));
    return;
  }
  const requestId = proxyDiagnostics.id(), requestStarted = Date.now();
  let received;
  try { received = await readProxyBody(req); }
  catch (error) {
    proxyDiagnostics.record({ requestId, kind: "local_rejection", source: "local", path: req.url,
      status: error.status || 400, receivedBytes: error.receivedBytes,
      declaredBytes: error.declaredBytes,
      elapsedMs: Date.now() - requestStarted });
    if (!res.destroyed) {
      res.writeHead(error.status || 400, { "Content-Type": "application/json", "Cache-Control": "no-store",
        "X-TokenX-Error-Source": "local", "X-TokenX-Request-Id": requestId, Connection: "close" });
      res.end(JSON.stringify(error.status === 413
        ? payloadTooLargeResponse({ source: "local", limitBytes: error.limitBytes,
          receivedBytes: error.receivedBytes, declaredBytes: error.declaredBytes, requestId })
        : { error: { code: error.code || "invalid_request", type: "invalid_request_error",
          message: error.code === "unsupported_request_encoding"
            ? "TokenX accepts identity or gzip request encoding." : "TokenX could not read the request body." } }));
    }
    return;
  }
  let bodyBuf = received.bytes;
  received.bytes = null;
  let currentRequest = null;
  let parsedRequest = null;
  let capabilityToken = null;
  let modelAlias;
  const creditIdentity = aiCreditReporter.capture();
  const requestGeneration = licenseClient.generation;
  const requestLicenseId = licenseClient.session?.licenseId;
  const requestScope = licenseClient.modelCatalogScope;
  const currentGrant = () => licenseClient.generation === requestGeneration &&
    licenseClient.session?.licenseId === requestLicenseId && licenseClient.modelCatalogScope === requestScope;
  let creditModel = "unknown";
  try { parsedRequest = JSON.parse(bodyBuf.toString()); creditModel = parsedRequest?.model || "unknown"; } catch {}
  const composition = payloadComposition(parsedRequest);
  let upstreamAttempt = 0, gzipAttempted = false, compressedBody = null, compressedSource = null;
  const modelRequest = req.method === "POST" && /\/(?:responses|chat\/completions)(?:\?|$)/.test(req.url)
    && parsedRequest && typeof parsedRequest === "object" && !Array.isArray(parsedRequest);
  const payloadReply = (recovery, wireBytes = bodyBuf.length) => {
    proxyDiagnostics.record({ requestId, kind: "payload_recovery", source: "upstream", path: req.url,
      model: creditModel, receivedBytes: received.receivedBytes, requestBytes: bodyBuf.length, wireBytes,
      encoding: compressedBody ? "gzip" : "identity", status: 413, attempt: upstreamAttempt,
      recovery, elapsedMs: Date.now() - requestStarted, ...composition });
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(413, { "Content-Type": "application/json", "Cache-Control": "no-store",
      "X-TokenX-Error-Source": "upstream", "X-TokenX-Request-Id": requestId });
    res.end(JSON.stringify(payloadTooLargeResponse({ requestBytes: bodyBuf.length, wireBytes, recovery, requestId })));
  };
  const requestFailed = error => {
    const status = error.code === "service_not_enabled" ? 403 : error.code === "credit_limit_reached" ? 429
      : ["model_pricing_unavailable", "unsupported_credit_request"].includes(error.code) ? 400 : error.code ? 503 : 500;
    proxyDiagnostics.record({ requestId, kind: "transport_error", source: "local", path: req.url,
      model: creditModel, receivedBytes: received.receivedBytes, requestBytes: bodyBuf.length,
      attempt: upstreamAttempt, status, elapsedMs: Date.now() - requestStarted });
    try { if (!res.headersSent) res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: error.code || error.message })); } catch {}
  };
  // Keep wire compatibility separate from the picker: a supported model may
  // still reject a newer client's optional parameter (e.g. GPT-5 mini context).
  // Malformed JSON and non-object bodies go to upstream validation verbatim.
  if (req.method === "POST" && /\/responses(?:\/compact)?$/.test(route) &&
      parsedRequest && typeof parsedRequest === "object" && !Array.isArray(parsedRequest)) {
    try {
      await ensureCodexModelSession();
    } catch (error) {
      dbg("[Codex] startup capability lookup failed:", error.message);
    }
    try {
      const routed = resolveCodexServiceTier(parsedRequest, codexCapabilities.models());
      if (routed.error) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: routed.error }));
        return;
      }
      modelAlias = routed.modelAlias;
      creditModel = routed.body.model || "unknown";
      const copilotModels = codexCapabilities.rawModels();
      // Rejections, retries, credit preflight and usage belong to the endpoint
      // Copilot actually receives, including when Codex selected a base + Fast.
      capabilityToken = codexCapabilities.token(routed.body.model);
      const normalized = normalizeCodexRequest(routed.body, {
        copilotModels, constraints: codexCapabilities.constraints(routed.body.model),
      });
      currentRequest = normalized.body;
      if (normalized.body !== parsedRequest) {
        bodyBuf = Buffer.from(JSON.stringify(normalized.body));
        for (const change of [...routed.changes, ...normalized.changes]) {
          log(`[Codex] ${change.field} ${JSON.stringify(change.from)} → ${JSON.stringify(change.to)} (${change.reason})`);
        }
      }
    } catch (error) {
      dbg("[Codex] request preparation failed:", error.message);
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { type: "server_error", code: "request_preparation_failed",
        message: "Unable to prepare the Copilot request. Please retry." } }));
      return;
    }
  }
  try {
    // A stale Copilot
    // token answers 401 / 400 "Not a valid API key for this workspace". Passing
    // that straight through made Codex CLI treat it as an auth failure and
    // reconnect over and over. Replay once with a fresh token instead — nothing
    // has been written to the client yet at that point.
    const sendCodex = async (attempt, compatibilityRetries = 0) => {
    if (res.destroyed || res.writableEnded) return;
    if (gzipAttempted && compressedBody && compressedSource !== bodyBuf) {
      compressedBody = await smallerGzip(bodyBuf);
      compressedSource = bodyBuf;
    }
    const wireBody = compressedBody || bodyBuf;
    const requestEncoding = compressedBody ? "gzip" : "identity";
    let checkedPolicy;
    const requestPolicy = () => [licenseClient.servicesVersion, licenseClient.quota?.settingsVersion, !!licenseClient.isCreditLimited?.()].join('/');
    const needsCreditPreflight = () => req.method === "POST" &&
      (licenseClient.servicesVersion != null || licenseClient.isCreditLimited?.()) && checkedPolicy !== requestPolicy();
    const checkCreditRequest = async () => {
      if (licenseClient.isCreditLimited?.() && !/\/(?:responses|chat\/completions)(?:\?|$)/.test(req.url)) throw Object.assign(new Error("unsupported_credit_request"), { code: "unsupported_credit_request" });
      await aiCreditReporter.beforeInference(creditModel, 'codex');
      checkedPolicy = requestPolicy();
    };
    // Stale credit access must refresh before token() can authorize it. Token
    // renewal can also discover a new credit policy, so check again afterwards.
    while (needsCreditPreflight()) await checkCreditRequest();
    const token = await ensureCopilotToken();
    while (needsCreditPreflight()) await checkCreditRequest();
    if (!currentGrant()) throw new Error("Activation changed during model request");
    const p = req.url.startsWith("/v1") ? req.url : `/v1${req.url}`;
    const headers = {
      "Content-Type": "application/json",
      "Content-Length": wireBody.length,
      ...(compressedBody ? { "Content-Encoding": "gzip" } : {}),
      Authorization: `Bearer ${token}`,
      "Editor-Version": "vscode/1.110.1", "Editor-Plugin-Version": "copilot-chat/0.38.2",
      "User-Agent": "GitHubCopilotChat/0.38.2", "Copilot-Integration-Id": "vscode-chat",
      "X-GitHub-Api-Version": "2025-10-01",
    };
    const attemptNumber = ++upstreamAttempt, attemptStarted = Date.now();
    let responseReceived = false, upstream;
    upstream = await upstreamHttpsRequest({
      hostname: COPILOT_API, path: p, method: req.method, headers,
    }, (upstreamRes) => {
      responseReceived = true;
      dbg(`[Codex] ${req.method} ${p} → ${upstreamRes.statusCode}`);
      proxyDiagnostics.record({ requestId, kind: "upstream_response", source: "upstream", path: p,
        model: creditModel, attempt: attemptNumber, receivedBytes: received.receivedBytes,
        requestBytes: bodyBuf.length, wireBytes: wireBody.length, encoding: requestEncoding,
        status: upstreamRes.statusCode, headers: upstreamRes.headers,
        elapsedMs: Date.now() - attemptStarted, ...composition });
      if (upstreamRes.statusCode === 413) {
        upstreamRes.on("error", () => {});
        // A gateway can reject headers before the large upload has finished.
        // Stop that rejected upload once its response is drained; a resulting
        // EPIPE must not overwrite the definite 413 or the recovery response.
        upstreamRes.once("end", () => { try { upstream?.destroy(); } catch {} });
        upstreamRes.resume();
        if (gzipAttempted || !modelRequest) { payloadReply(gzipAttempted ? "rejected" : "unavailable", wireBody.length); return; }
        gzipAttempted = true;
        void (async () => {
          try { compressedBody = await smallerGzip(bodyBuf); compressedSource = bodyBuf; }
          catch { payloadReply("unavailable"); return; }
          if (!compressedBody) { payloadReply("not_smaller"); return; }
          proxyDiagnostics.record({ requestId, kind: "payload_recovery", source: "upstream", path: p,
            model: creditModel, receivedBytes: received.receivedBytes, requestBytes: bodyBuf.length,
            wireBytes: compressedBody.length, encoding: "gzip", status: 413, recovery: "gzip_retry",
            attempt: attemptNumber, elapsedMs: Date.now() - requestStarted, ...composition });
          // Re-enter the normal authorization/credit guards before sending any
          // retry bytes. Content is unchanged and only an explicit 413 retries.
          await sendCodex(attempt, compatibilityRetries);
        })().catch(requestFailed);
        return;
      }
      if (compressedBody && upstreamRes.statusCode === 415) {
        upstreamRes.on("error", () => {}); upstreamRes.resume();
        payloadReply("unsupported", wireBody.length); return;
      }
      // 401 is always auth. A 400 is only auth-related when it carries the
      // "not a valid API key" / "Authorization header is badly formatted" text —
      // every other 400 (bad model, invalid reasoning.effort, oversized body) is a
      // real client error. Treating ALL 400s as auth used to nuke the token cache
      // and re-upload the whole request (images included) for nothing, doubling
      // latency on errors that could never succeed. So peek at the body first.
      if (upstreamRes.statusCode === 401 && attempt === 0) {
        upstreamRes.resume(); // drain; we replay instead of surfacing this
        copilotToken = null; copilotTokenExpiry = 0;
        log(`[Codex] token rejected (401) — refreshing and retrying once`);
        sendCodex(1, compatibilityRetries).catch(e => {
          try { res.writeHead(502, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: e.message })); } catch {}
        });
        return;
      }
      if ([400, 403, 404, 410].includes(upstreamRes.statusCode)) {
        // Buffer the error before writing client headers. Authentication and
        // safe optional-parameter compatibility errors have separate bounds;
        // all other request errors are surfaced unchanged.
        const eb = []; let errorBytes = 0;
        upstreamRes.on("data", d => { errorBytes += d.length; if (errorBytes <= MAX_ERROR_BYTES) eb.push(d); });
        upstreamRes.on("end", () => {
          if (errorBytes > MAX_ERROR_BYTES) {
            try { res.writeHead(502, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: { code: "upstream_error_too_large", message: "The model service returned an oversized error response." } })); } catch {}
            return;
          }
          const body = Buffer.concat(eb).toString();
          if (compressedBody && isCompressionRejection(upstreamRes.statusCode, body)) {
            payloadReply("unsupported", wireBody.length); return;
          }
          if (upstreamRes.statusCode === 400 && isAuthFailureBody(body) && attempt === 0) {
            copilotToken = null; copilotTokenExpiry = 0;
            log(`[Codex] token rejected (400) — refreshing and retrying once`);
            sendCodex(1, compatibilityRetries).catch(e => {
              try { res.writeHead(502, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: e.message })); } catch {}
            });
          } else {
            codexCapabilities.observeFailure(currentRequest?.model, capabilityToken, upstreamRes.statusCode, body);
            if (upstreamRes.statusCode === 400 && compatibilityRetries < 3 && currentRequest) {
              try {
                const request = currentRequest;
                const repaired = retryCodexRequest(request, body);
                if (repaired.body !== request) {
                  codexCapabilities.learn(request.model, capabilityToken, repaired.constraints);
                  currentRequest = repaired.body;
                  bodyBuf = Buffer.from(JSON.stringify(currentRequest));
                  log(`[Codex] ${request.model} learned ${repaired.changes.map(change => change.field).join(", ")} — retrying`);
                  sendCodex(attempt, compatibilityRetries + 1).catch(e => {
                    try { res.writeHead(502, { "Content-Type": "application/json" });
                      res.end(JSON.stringify({ error: e.message })); } catch {}
                  });
                  return;
                }
              } catch {}
            }
            // Genuine client error — surface it verbatim, immediately.
            try {
              res.writeHead(upstreamRes.statusCode, { "Content-Type": upstreamRes.headers["content-type"] || "application/json" });
              res.end(body);
            } catch {}
          }
        });
        upstreamRes.on("error", () => { try { res.writeHead(502); res.end(); } catch {} });
        return;
      }
      if (upstreamRes.statusCode === 401 || upstreamRes.statusCode === 400) {
        // Second attempt still failing — clear the token so the NEXT request re-mints.
        if (upstreamRes.statusCode === 401) { copilotToken = null; copilotTokenExpiry = 0; }
      }
      const contentType = String(upstreamRes.headers["content-type"] || "").toLowerCase();
      const contentEncoding = String(upstreamRes.headers["content-encoding"] || "").toLowerCase();
      if (creditIdentity && req.method === "POST" && upstreamRes.statusCode >= 200 && upstreamRes.statusCode < 300
          && /\/(?:responses|chat\/completions)(?:\?|$)/.test(p)) {
        const usage = createUsageObserver({ model: creditModel, contentType, contentEncoding,
          clock: () => licenseClient.serverNow(),
          onUsage: record => {
            // Copilot sometimes reports the Standard ID for a Fast inference.
            // Preserve observed counters and unexpected upstream model IDs.
            if (modelAlias && (record.model === modelAlias.from || record.model === modelAlias.to)) {
              record.model = creditModel;
            }
            aiCreditReporter.record(creditIdentity, record);
          } });
        upstreamRes.on("data", chunk => usage.write(chunk));
        upstreamRes.once("end", usage.finish);
        upstreamRes.once("close", usage.finish);
        upstreamRes.once("error", usage.finish);
      }

      const normalizeResponsesSse = upstreamRes.statusCode === 200
        && p.includes("/responses")
        && contentType.includes("text/event-stream")
        && (!contentEncoding || contentEncoding === "identity");
      const responseHeaders = { ...(normalizeResponsesSse
        ? normalizeModelAliasHeaders(upstreamRes.headers, modelAlias) : upstreamRes.headers) };
      if (normalizeResponsesSse) delete responseHeaders["content-length"];
      res.writeHead(upstreamRes.statusCode, responseHeaders);
      if (normalizeResponsesSse) {
        const normalizer = createResponsesSseNormalizer({ modelAlias, onEvent: event => {
          if (!currentRequest || (!["error", "response.failed"].includes(event.type) &&
              !event.error && !event.response?.error)) return;
          const error = { error: event.error || event.response?.error || event };
          const repair = retryCodexRequest(currentRequest, error);
          if (repair.changes.length) codexCapabilities.learn(currentRequest.model, capabilityToken, repair.constraints);
          codexCapabilities.observeFailure(currentRequest.model, capabilityToken, 400, error);
        } });
        normalizer.on("error", (e) => {
          dbg(`[Codex] SSE id normalizer error: ${e.message}`);
          try { res.end(); } catch {}
        });
        upstreamRes.pipe(normalizer).pipe(res);
      } else {
        upstreamRes.pipe(res);
      }
      // pipe() does not end the destination when the source errors, so a
      // mid-stream upstream drop would leave the client hanging. Close both ends
      // explicitly, and tear down the upstream if the client disconnects first.
      upstreamRes.on("error", (e) => { dbg(`[Codex] upstream stream error: ${e.message}`); try { res.end(); } catch {} });
      res.on("close", () => { try { upstreamRes.destroy(); } catch {} });
    });
    activeCodexRequests.add(upstream);
    const releaseRequest = () => activeCodexRequests.delete(upstream);
    upstream.on("close", releaseRequest);
    res.on("close", () => { releaseRequest(); try { upstream.destroy(); } catch {} });
    upstream.on("error", e => {
      if (responseReceived) return;
      proxyDiagnostics.record({ requestId, kind: "transport_error", source: "local", path: p,
        model: creditModel, attempt: attemptNumber, receivedBytes: received.receivedBytes,
        requestBytes: bodyBuf.length, wireBytes: wireBody.length, encoding: requestEncoding,
        status: 502, elapsedMs: Date.now() - attemptStarted });
      try { if (!res.headersSent) res.writeHead(502); res.end(JSON.stringify({ error: e.message })); } catch {}
    });
    // A lease or policy can change while the connection/TLS handshake is in
    // flight. Complete any newly required preflight before writing model bytes.
    try {
      while (needsCreditPreflight()) await checkCreditRequest();
      if (!licenseClient.allowsService('codex')) throw Object.assign(new Error('service_not_enabled'),{code:'service_not_enabled'});
      if (!codexEnabled || !licenseClient.isAuthorized() || !currentGrant()) throw new Error(licenseClient.pauseReason?.() || "codex_paused");
    } catch (error) { releaseRequest(); upstream.destroy(); throw error; }
    if (res.destroyed || res.writableEnded) { releaseRequest(); upstream.destroy(); return; }
    await writeProxyBody(upstream, wireBody, () => responseReceived || res.destroyed || res.writableEnded);
    };
    await sendCodex(0);
  } catch (e) {
    requestFailed(e);
  }
});

// ─── UI server ─────────────────────────────────────────────────────────────
const WINDOW_CLOSE_GRACE_MS = 5000;
let windowCloseTimer = null;
function cancelWindowClose() {
  if (windowCloseTimer) clearTimeout(windowCloseTimer);
  windowCloseTimer = null;
}
function scheduleWindowClose() {
  if (process.argv.includes("--no-open")) return;
  cancelWindowClose();
  windowCloseTimer = setTimeout(() => {
    windowCloseTimer = null;
    log("[Bridge] Window closed, shutting down");
    shutdown();
  }, WINDOW_CLOSE_GRACE_MS);
  if (typeof windowCloseTimer.unref === "function") windowCloseTimer.unref();
}

const ui = http.createServer(async (req, res) => {
  const origin = req.headers?.origin;
  if (origin && origin !== `http://127.0.0.1:${UI_PORT}` && origin !== `http://localhost:${UI_PORT}`) {
    res.writeHead(403, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: "invalid_origin" })); return;
  }
  // Reload/navigation also fires pagehide. A returning document, status poll
  // or heartbeat cancels the close notice before it can stop an active bridge.
  if (req.url !== "/api/closing") cancelWindowClose();
  if (await codexOpenHandler(req, res)) return;
  if (await claudeOpenHandler(req, res)) return;
  if (await grokOpenHandler(req, res)) return;
  if (await clientControl(req, res)) return;
  if (req.method === "POST" && req.url === "/api/token-login") {
    const chunks = []; for await (const c of req) chunks.push(c);
    let token = "";
    try { token = (JSON.parse(Buffer.concat(chunks).toString()).token || "").trim(); } catch {}
    if (!token) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, reason: "invalid_code" })); return;
    }

    try {
      await licenseClient.activate(token);
      resumeClaude = false;
      resumeGrok = false;
      stopGrokLocally();
      stopClaudeLocally();
      clearCopilotModelCache();
      copilotToken = licenseClient.grant.copilotToken;
      copilotTokenExpiry = licenseClient.grant.tokenExpiresAt;
      lastAuthError = null;
      codexEnabled = licenseClient.allowsService('codex');
      await syncUsage();
      if (codexEnabled) await writeCodexConfig();
      saveSession();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    } catch (error) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, reason: error.code || "verification_unavailable" }));
    }
    return;
  }
  if (req.method === "POST" && req.url === "/api/heartbeat") {
    lastHeartbeat = Date.now();
    res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: true })); return;
  }
  // The UI sends navigator.sendBeacon on pagehide for closes AND reloads.
  // Allow a returning page to cancel this notice. This replaces the heartbeat
  // watchdog, which could not tell a genuinely-closed window from one that Edge
  // merely FROZE in the background (Efficiency Mode / sleeping tabs) — the frozen
  // window stops sending heartbeats, so the bridge used to kill itself while the
  // user was still working, producing ConnectionRefused. A frozen window does NOT
  // fire pagehide, so this explicit notice lets the bridge survive minimization.
  if (req.method === "POST" && req.url === "/api/closing") {
    res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: true }));
    scheduleWindowClose();
    return;
  }
  if (req.method === "POST" && req.url === "/api/focus") {
    focusAppWindow();
    res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: true })); return;
  }
  if (req.url === "/api/status") {
    const verified = licenseClient.isAuthorized();
    const quotaBlocked = !!licenseClient.quotaBlocked?.();
    const services = licenseClient.serviceStatus();
    const effectiveActive = codexEnabled && services.codex && verified && !quotaBlocked;
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ connected: licenseClient.hasSession(), verified, effectiveActive, services,
      ...claudeBridge.status(),...grokBridge.status(),claudeDesktopLaunchSupported:claudeDesktopLauncher.supported,
      authError: licenseClient.lastError || lastAuthError, codexEnabled, desktopLaunchSupported: codexDesktopLauncher.supported, pauseReason: anyServiceEnabled() && !verified ? licenseClient.pauseReason?.() || "verification_unavailable" : null, usage: licenseClient.usageStatus?.() || null, quota: licenseClient.quotaStatus?.() || null, usageDiagnostics: usageReporter.diagnostics(), licenseExpiresAt: licenseClient.licenseExpiresAt, aiCreditDiagnostics: aiCreditReporter.diagnostics(), inbox: clientInbox.status(), update: appUpdater.status(), proxyPort: PROXY_PORT, version: APP_VERSION, releaseDate: APP_DATE })); return;
  }
  if (req.method === "POST" && req.url === "/api/toggle-codex") {
    const host = req.headers?.host;
    if (![`127.0.0.1:${UI_PORT}`, `localhost:${UI_PORT}`].includes(host) || req.headers?.['sec-fetch-site'] === 'cross-site') {
      res.writeHead(403, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: "invalid_origin" })); return;
    }
    try {
      const state = await codexControl.toggle();
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(state));
    } catch (error) {
      const code = /^[a-z_]{1,80}$/.test(error.code || "") ? error.code : "operation_failed";
      res.writeHead(code === "not_connected" ? 400 : 503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: code, ...codexControl.snapshot() }));
    }
    return;
  }
  if (req.method === "POST" && req.url === "/api/disconnect") {
    // Enqueue a final report while this license's secure session still exists.
    void usageReporter.stop();
    stopCodexRequests();
    resumeClaude = false;
    resumeGrok = false;
    stopGrokLocally();
    stopClaudeLocally();
    void aiCreditReporter.flush({ force: true });
    try { licenseClient.disconnect(); }
    catch (error) { res.writeHead(503, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: error.code || "device_store_unavailable" })); return; }
    if (codexEnabled) restoreCodexConfig();
    copilotToken = null; codexEnabled = false; lastAuthError = null;
    // Expiry must be zeroed alongside the token it describes: a stale non-zero
    // expiry paired with a fresh token from the *next* sign-in would make the
    // cache look valid when it is not.
    copilotTokenExpiry = 0;
    clearCopilotModelCache();
    saveSession();
    res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: true, next: "token" })); return;
  }
  if (req.url === "/tokenx.svg" || req.url.startsWith("/tokenx.svg?") || req.url === "/favicon.svg" || req.url.startsWith("/favicon.svg?")) {
    res.writeHead(200, { "Content-Type": "image/svg+xml", "Cache-Control": "no-store, max-age=0" });
    res.end(getAssetText("tokenx.svg")); return;
  }
  if (req.url === "/codex-logo.png") {
    res.writeHead(200, { "Content-Type": "image/png" });
    res.end(getAsset("codex.png")); return;
  }
  if (req.url === "/favicon.ico") {
    if (process.platform === "win32") {
      res.writeHead(200, { "Content-Type": "image/x-icon" });
      res.end(getAsset("tokenx-icon.ico")); return;
    }
    res.writeHead(200, { "Content-Type": "image/svg+xml" });
    res.end(getAssetText("tokenx.svg")); return;
  }
  if (req.url === "/manifest.json") {
    res.writeHead(200, { "Content-Type": "application/manifest+json" });
    res.end(JSON.stringify({ name: "TokenX", short_name: "TokenX", start_url: "/", display: "standalone", background_color: "#0a0c10", theme_color: "#7c6cf0", icons: [{ src: "/tokenx.svg", sizes: "any", type: "image/svg+xml" }] }));
    return;
  }
  if (req.url.startsWith("/api/")) {
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found" })); return;
  }
  res.writeHead(200, { "Content-Type": "text/html" }); res.end(HTML);
});

function cleanupOnExit() {
  stopGrokLocally();
  stopClaudeLocally();
  if (codexEnabled) restoreCodexConfig();
}
let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(inboxTimer); clearInterval(updateTimer);
  stopCodexRequests();
  if (usageDeadlineTimer) clearTimeout(usageDeadlineTimer);
  cancelWindowClose();
  cleanupOnExit();
  // Normal quit gets a short best-effort final report; network failure cannot hang quit.
  Promise.race([Promise.all([usageReporter.stop(), aiCreditReporter.flush({ force: true }).then(() => aiCreditReporter.settle()), proxyDiagnostics.idle()]),new Promise(resolve => setTimeout(resolve,1800))])
    .finally(() => process.exit(0));
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

let lastHeartbeat = 0;

function focusAppWindow() {
  if (windowsDashboard) openAppWindow(`http://127.0.0.1:${UI_PORT}`);
}

function openBrowser() {
  if (!process.argv.includes("--no-open")) openAppWindow(`http://127.0.0.1:${UI_PORT}`);
}

const testReq = http.get(`http://127.0.0.1:${UI_PORT}/api/status`, () => {
  // Already running — ask the server to focus its window
  const focusReq = http.request({ hostname: "127.0.0.1", port: UI_PORT, path: "/api/focus", method: "POST" }, () => process.exit(0));
  focusReq.on("error", () => process.exit(0));
  focusReq.end();
});
testReq.on("error", () => {
  proxy.listen(PROXY_PORT, "127.0.0.1", () => log(`[Bridge] Codex proxy on http://127.0.0.1:${PROXY_PORT}`));
  ui.listen(UI_PORT, "127.0.0.1", async () => {
    log(`[Bridge] UI on http://127.0.0.1:${UI_PORT}`);
    await loadSession();
    void clientInbox.tick();
    void appUpdater.check().catch(() => {});
    openBrowser();
    // Shutdown is now driven by an explicit /api/closing beacon the UI sends on
    // genuine window close (see the route above). We deliberately no longer kill
    // the bridge on a heartbeat gap: Edge/Windows freezes backgrounded windows
    // (0 K working set), which stalls the heartbeat and used to make the bridge
    // commit suicide mid-session → ConnectionRefused. Surviving a frozen window
    // is far more important than promptly reaping a force-killed one (the latter
    // just lingers on localhost and is reused by the single-instance guard on the
    // next launch).
  });
});
testReq.end();
