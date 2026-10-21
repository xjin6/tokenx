const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { injectCodexConfig } = require('../lib/codex-config');

// Explicit opt-in: start only a new diagnostic CLI against a random loopback
// fixture. Never load the live Codex home, any live application session, or upstream.
const executable = process.env.TOKENX_TEST_CODEX;
test('native Codex CLI and desktop backend work without inherited API keys on Windows', {
  skip: !executable, timeout: 60000,
}, async t => {
  const parent = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, 'tokenx-native-auth-'));
  const requests = [];
  const children = [];
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push({ method: request.method, url: request.url, authorization: request.headers.authorization });
    if (request.method !== 'POST' || request.url !== '/v1/responses') {
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'unexpected_fixture_route' }));
      return;
    }
    const part = { type: 'output_text', text: 'TOKENX_LOCAL_AUTH_OK', annotations: [] };
    const item = { id: 'msg_local_auth_test', type: 'message', role: 'assistant', status: 'completed', content: [part] };
    const completed = { id: 'resp_local_auth_test', object: 'response', created_at: 1, model: 'gpt-5.4', status: 'completed',
      output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
    const events = [
      { type: 'response.created', response: { ...completed, status: 'in_progress', output: [] } },
      { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } },
      { type: 'response.content_part.added', output_index: 0, item_id: item.id, content_index: 0, part: { ...part, text: '' } },
      { type: 'response.output_text.delta', output_index: 0, item_id: item.id, content_index: 0, delta: part.text },
      { type: 'response.output_text.done', output_index: 0, item_id: item.id, content_index: 0, text: part.text },
      { type: 'response.content_part.done', output_index: 0, item_id: item.id, content_index: 0, part },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: completed },
    ];
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    response.end(events.map((event, sequence_number) => `event: ${event.type}\ndata: ${JSON.stringify({ ...event, sequence_number })}\n\n`).join(''));
  });
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        const closed = new Promise(resolve => child.once('close', resolve));
        child.kill(); await closed;
      }
    }
    await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
    assert.equal(path.dirname(root), parent);
    assert.ok(path.basename(root).startsWith('tokenx-native-auth-'));
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  assert.notEqual(port, 18921);
  assert.notEqual(port, 18922);

  async function run(name, inheritedKey, authFile, { legacy = false, desktop = false } = {}) {
    const directory = path.join(root, name);
    const home = path.join(directory, 'codex-home');
    fs.mkdirSync(home, { recursive: true });
    const config = injectCodexConfig('model = "gpt-5.4"\ncli_auth_credentials_store = "file"\ncheck_for_update_on_startup = false\n', port,
      { platform: legacy ? 'darwin' : 'win32' });
    fs.writeFileSync(path.join(home, 'config.toml'), config);
    if (authFile) fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'PROXY_MANAGED' }));
    const env = {};
    // No inherited account variables, proxy credentials, app settings, or API
    // keys: keep only the OS essentials and redirect all diagnostic user state.
    for (const [key, value] of Object.entries(process.env)) {
      if (/^(SystemRoot|windir|PATH|PATHEXT|ComSpec|ProgramFiles(?:\(x86\))?|ProgramW6432)$/i.test(key)) env[key] = value;
    }
    Object.assign(env, { HOME: directory, USERPROFILE: directory, CODEX_HOME: home,
      LOCALAPPDATA: path.join(directory, 'local'), APPDATA: path.join(directory, 'roaming'),
      TEMP: directory, TMP: directory, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' });
    if (inheritedKey !== undefined) env.OPENAI_API_KEY = inheritedKey;
    if (desktop) return runDesktop(directory, env);
    return new Promise((resolve, reject) => {
      const child = spawn(executable, ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', '--ephemeral', '--json',
        'Return the local fixture response without using tools.'], { cwd: directory, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      children.push(child);
      let stdout = '', stderr = '';
      child.stdout.on('data', chunk => { stdout += chunk; });
      child.stderr.on('data', chunk => { stderr += chunk; });
      const timeout = setTimeout(() => { child.kill(); reject(new Error('Isolated native auth test timed out')); }, 15000);
      child.once('error', error => { clearTimeout(timeout); reject(error); });
      child.once('close', code => { clearTimeout(timeout); resolve({ code, stdout, stderr }); });
    });
  }

  async function runDesktop(directory, env) {
    const child = spawn(executable, ['app-server', '--stdio'], {
      cwd: directory, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    children.push(child);
    let buffer = '', stderr = '', sequence = 0, targetThread;
    const pending = new Map(), notifications = [];
    let finishTurn, failTurn;
    const turnDone = new Promise((resolve, reject) => { finishTurn = resolve; failTurn = reject; });
    // A failure can happen before turn/start; keep it handled until awaited.
    turnDone.catch(() => {});
    function fail(error) { for (const request of pending.values()) request.reject(error); pending.clear(); failTurn(error); }
    child.on('error', fail);
    child.on('exit', code => { if (code) fail(new Error('Isolated desktop backend exited: ' + stderr)); });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.stdout.on('data', chunk => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
        let message; try { message = JSON.parse(line); } catch { continue; }
        const request = pending.get(message.id);
        if (request) {
          pending.delete(message.id);
          message.error ? request.reject(new Error(JSON.stringify(message.error))) : request.resolve(message.result);
        } else if (message.method) {
          notifications.push(message);
          if (message.method === 'turn/completed' && message.params.threadId === targetThread) finishTurn(message.params.turn);
        }
      }
    });
    function call(method, params) {
      return new Promise((resolve, reject) => {
        pending.set(++sequence, { resolve, reject });
        child.stdin.write(JSON.stringify({ id: sequence, method, params }) + '\n');
      });
    }
    const timer = setTimeout(() => { child.kill(); fail(new Error('Isolated desktop auth test timed out')); }, 20000);
    try {
      await call('initialize', { clientInfo: { name: 'tokenx-native-auth-test', version: '1' }, capabilities: {} });
      child.stdin.write('{"method":"initialized"}\n');
      const started = await call('thread/start', { model: 'gpt-5.4', modelProvider: 'tokenx', cwd: directory,
        approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true });
      targetThread = started.thread.id;
      await call('turn/start', { threadId: targetThread, input: [{ type: 'text', text: 'Return the local fixture response without using tools.' }] });
      const turn = await turnDone;
      assert.equal(turn.status, 'completed', JSON.stringify(turn));
      return { code: 0, stdout: JSON.stringify(notifications), stderr };
    } finally { clearTimeout(timer); child.stdin.end(); }
  }

  await t.test('a process started before environment setup fails even with placeholder auth.json', async () => {
    const result = await run('stale-environment', undefined, true, { legacy: true });
    assert.notEqual(result.code, 0);
    assert.match(result.stdout + result.stderr, /Missing environment variable:.*OPENAI_API_KEY/s);
    assert.equal(requests.length, 0, 'a missing inherited key fails before contacting the bridge');
  });
  for (const authFile of [false, true]) {
    await t.test(`Windows sends the public bridge bearer without any API-key environment and ${authFile ? 'with' : 'without'} auth.json`, async () => {
      const count = requests.length;
      const result = await run(authFile ? 'with-auth-file' : 'without-auth-file', undefined, authFile);
      assert.equal(result.code, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /TOKENX_LOCAL_AUTH_OK/);
      assert.doesNotMatch(result.stdout + result.stderr, /Missing environment variable/);
      assert.equal(requests.length, count + 1);
      assert.equal(requests.at(-1).url, '/v1/responses');
      assert.equal(requests.at(-1).authorization, 'Bearer PROXY_MANAGED', 'the bridge only needs its public placeholder');
    });
  }
  for (const [name, inheritedKey] of [['empty-key', ''], ['unrelated-key', 'unrelated-disposable-value']]) {
    await t.test(`Windows ignores an ${name} inherited from a desktop launcher`, async () => {
      const result = await run(name, inheritedKey, false);
      assert.equal(result.code, 0, result.stdout + result.stderr);
      assert.equal(requests.at(-1).authorization, 'Bearer PROXY_MANAGED');
    });
  }
  await t.test('the real desktop app-server completes a chat with no environment key or auth.json', async () => {
    const count = requests.length;
    const result = await run('desktop-backend', undefined, false, { desktop: true });
    assert.match(result.stdout, /TOKENX_LOCAL_AUTH_OK/);
    assert.doesNotMatch(result.stdout + result.stderr, /Missing environment variable/);
    assert.equal(requests.length, count + 1);
    assert.equal(requests.at(-1).authorization, 'Bearer PROXY_MANAGED');
  });
});
