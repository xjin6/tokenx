const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const test = require("node:test");
const { injectCodexConfig } = require("../src/codex-config");
const { codexImageMcpLaunchConfig } = require("../src/codex-image-mcp");

const executable = process.env.TOKENX_TEST_CODEX;

test("native Codex exposes image generation and starts the managed TokenX image MCP for a new thread", {
  skip: !executable, timeout: 20000,
}, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tokenx-native-image-mcp-"));
  let child;
  t.after(async () => {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exit = new Promise(resolve => child.once("exit", resolve));
      child.kill(); await exit;
    }
    const resolved = path.resolve(root);
    assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith("tokenx-native-image-mcp-"));
    await fs.promises.rm(resolved, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const baseline = 'model = "gpt-5.6-sol"\ncheck_for_update_on_startup = false\n' +
    'cli_auth_credentials_store = "file"\nmcp_oauth_credentials_store = "file"\n' +
    'chatgpt_base_url = "http://127.0.0.1:1/backend-api"\n';
  fs.writeFileSync(path.join(root, "config.toml"), injectCodexConfig(baseline, 1, {
    chatgptAuth: true, imageMcp: codexImageMcpLaunchConfig(),
  }));
  const env = {
    HOME: root, USERPROFILE: root, CODEX_HOME: root, APPDATA: root, LOCALAPPDATA: root,
    HTTP_PROXY: "http://127.0.0.1:1", HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1,localhost",
  };
  for (const key of ["PATH", "SystemRoot", "WINDIR", "TMPDIR", "TMP", "TEMP", "LANG"]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }

  child = spawn(executable, ["app-server", "--stdio"], {
    cwd: root,
    env,
    stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
  });
  child.stderr.resume();
  let buffer = "", sequence = 0;
  const pending = new Map();
  let readyResolve;
  const ready = new Promise(resolve => { readyResolve = resolve; });
  child.stdout.on("data", chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
      let message; try { message = JSON.parse(line); } catch { continue; }
      const request = pending.get(message.id);
      if (request) {
        pending.delete(message.id);
        message.error ? request.reject(new Error(JSON.stringify(message.error))) : request.resolve(message.result);
      } else if (message.method === "mcpServer/startupStatus/updated" &&
          message.params?.name === "tokenx_image" && message.params?.status === "ready") {
        readyResolve();
      }
    }
  });
  child.on("error", error => { for (const request of pending.values()) request.reject(error); });
  child.on("exit", () => { for (const request of pending.values()) request.reject(new Error("native app-server exited")); });
  const call = (method, params) => new Promise((resolve, reject) => {
    pending.set(++sequence, { resolve, reject });
    child.stdin.write(JSON.stringify({ id: sequence, method, params }) + "\n");
  });
  await call("initialize", {
    clientInfo: { name: "tokenx-native-image-mcp-test", version: "1" },
    capabilities: { experimentalApi: true },
  });
  child.stdin.write('{"method":"initialized","params":{}}\n');
  const capabilities = await call("modelProvider/capabilities/read", {});
  assert.equal(capabilities.imageGeneration, true);
  await call("thread/start", {
    modelProvider: "tokenx", model: "gpt-5.6-sol", cwd: root,
    ephemeral: true, approvalPolicy: "never", sandbox: "read-only",
  });
  let timeout;
  try {
    await Promise.race([
      ready,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error("image MCP did not become ready")), 10000);
        timeout.unref();
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
  const status = await call("mcpServerStatus/list", {});
  const server = status.data.find(item => item.name === "tokenx_image");
  assert.equal(server?.tools?.imagegen?.name, "imagegen");
});
