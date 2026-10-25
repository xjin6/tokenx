// Explicit release verification: synthetic device and disposable code only.
// Never launches Codex, reads live client files, or requests model inference.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { LicenseClient } = require('../src/license-client');
const { injectCodexConfig, restoreCodexConfigContents } = require('../src/codex-config');
const ROOT = path.resolve(import.meta.dirname, '..');
const ENTRY = 'https://auth.tokenx.dns.army';
const AUTHORITY = 'https://tokenx-licenses.tokenx-access-5934.workers.dev';
const EXPECTED_IDS = ['kobashi', 'copilot-bridge'];
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const ensure = (condition, code) => {
  if (!condition) throw Object.assign(new Error(code), { publicCode: code });
};
const safeReason = error => error.publicCode ||
  (/^[a-z_]{1,60}$/.test(error.code || '') ? error.code : 'verification_failed');

function syntheticDevice() {
  let stored = null;
  const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return {
    identity: () => ({ publicKey: pair.publicKey.export({ format: 'jwk' }) }),
    sign: message => crypto.sign('sha256', Buffer.from(message), {
      key: pair.privateKey, dsaEncoding: 'ieee-p1363',
    }).toString('base64url'),
    readSession: () => stored,
    writeSession: value => { stored = value; },
    deleteSession: () => { stored = null; },
  };
}

function fingerprint(row) {
  // Exclude counters, first/last seen and derived quota snapshots. They may
  // legitimately change while customers are using the service.
  const keys = ['id', 'code', 'prefix', 'note', 'status', 'expires_at', 'source_id',
    'created_at', 'binding_version', 'device_limit', 'daily_limit_seconds',
    'credit_limit_microcredits', 'daily_reset_minute', 'sort_position'];
  return crypto.createHash('sha256').update(JSON.stringify(
    Object.fromEntries(keys.map(key => [key, row[key] ?? null])),
  )).digest('hex');
}

function baseline(rows) {
  ensure(rows.every(row => UUID.test(row.id || '')), 'invalid_license_list');
  const records = new Map(rows.map(row => [row.id, fingerprint(row)]));
  ensure(records.size === rows.length, 'duplicate_license_list');
  return records;
}

function aggregate(records) {
  return crypto.createHash('sha256').update(JSON.stringify([...records].sort(([a], [b]) => a.localeCompare(b)))).digest('hex');
}

function validatePolicy(client) {
  ensure(client.hasAuthorization(), 'device_grant_missing');
  ensure(client.grant.usageProtocol === 2, 'usage_protocol_missing');
  const ids = client.grant.codexProviderIds;
  ensure(Array.isArray(ids) && ids.length === EXPECTED_IDS.length &&
    EXPECTED_IDS.every((id, index) => ids[index] === id), 'compatibility_policy_mismatch');
}

function verifyConfig(source, platform) {
  ensure(/^model_provider = "tokenx"$/m.test(source), 'new_provider_default_missing');
  for (const id of ['tokenx', ...EXPECTED_IDS]) {
    const marker = `[model_providers.${id}]`;
    ensure(source.split(marker).length === 2, 'provider_definition_missing_or_duplicate');
    const block = source.slice(source.indexOf(marker) + marker.length).split(/\r?\n\[/)[0];
    ensure(/^name = "TokenX"$/m.test(block), 'provider_display_name_mismatch');
    ensure(/^base_url = "http:\/\/127\.0\.0\.1:18921\/v1"$/m.test(block), 'provider_endpoint_mismatch');
    ensure(/^wire_api = "responses"$/m.test(block), 'provider_wire_api_mismatch');
    if (platform === 'win32') {
      ensure(/^experimental_bearer_token = "PROXY_MANAGED"$/m.test(block) &&
        /^requires_openai_auth = false$/m.test(block) && !/^env_key\s*=/m.test(block), 'windows_alias_auth_mismatch');
    } else ensure(/^env_key = "OPENAI_API_KEY"$/m.test(block), 'mac_alias_auth_mismatch');
  }
  ensure(source.includes('[mcp_servers.release_check]\ncommand = "synthetic-local-tool"'), 'unrelated_settings_changed');
}

export async function verifyProviderCompatibility({
  origin, adminSecret, fetchImpl = fetch,
  wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
  checkpointDirectory = os.tmpdir(),
}) {
  ensure([ENTRY, AUTHORITY].includes(origin), 'unexpected_release_origin');
  ensure(typeof adminSecret === 'string' && adminSecret.length >= 32, 'administrator_credential_unavailable');
  const runId = crypto.randomUUID();
  const note = `TokenX 2.3.1 provider compatibility self-check ${runId}`;
  const checkpoint = path.join(checkpointDirectory, `tokenx-provider-compat-cleanup-${runId}.json`);
  const checks = [], requests = [];
  let stage = 'baseline', fixtureId = null, before = null, after = null;
  let mutationAttempted = false, cleanupComplete = false, failure = null;
  let deadline = Date.now() + 180000;
  const startedAt = new Date().toISOString();

  async function call(route, body, { base = origin, admin = false, method = body === undefined ? 'GET' : 'POST' } = {}) {
    ensure([origin, AUTHORITY].includes(base), 'unexpected_request_origin');
    ensure(route === '/health' || route === '/admin/api/licenses' ||
      /^\/admin\/api\/licenses\?offset=\d+&sort=custom$/.test(route) ||
      /^\/admin\/api\/licenses\/[a-f0-9-]{36}$/.test(route) ||
      ['/v1/challenge', '/v1/activate', '/v1/renew'].includes(route), 'unexpected_request_route');
    ensure(Date.now() < deadline, 'verification_deadline');
    const response = await fetchImpl(base + route, {
      method, redirect: 'error', credentials: 'omit',
      signal: AbortSignal.timeout(Math.min(35000, Math.max(1, deadline - Date.now()))),
      headers: { 'Content-Type': 'application/json', ...(admin ? { Authorization: `Bearer ${adminSecret}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const reader = response.body?.getReader();
    ensure(reader, 'empty_service_response');
    const parts = []; let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        ensure(size <= 2 * 1024 * 1024, 'oversized_service_response');
        parts.push(value);
      }
    } finally { await reader.cancel().catch(() => {}); }
    let data;
    try { data = JSON.parse(Buffer.concat(parts).toString('utf8')); }
    catch { ensure(false, 'non_json_service_response'); }
    requests.push({ stage, status: response.status });
    return { status: response.status, body: data };
  }

  async function rows(base = origin) {
    const result = [];
    for (let offset = 0; offset < 10000; offset += 100) {
      const page = await call(`/admin/api/licenses?offset=${offset}&sort=custom`, undefined, { base, admin: true });
      ensure(page.status === 200 && Array.isArray(page.body.licenses), 'license_list_failed');
      result.push(...page.body.licenses);
      if (page.body.licenses.length < 100) return result;
    }
    ensure(false, 'license_list_limit');
  }

  try {
    const health = await call('/health');
    ensure(health.status === 200 && health.body.configured === true, 'service_health_failed');
    before = baseline(await rows());
    checks.push('existing-license baseline recorded');

    stage = 'disposable activation';
    fs.writeFileSync(checkpoint, JSON.stringify({ origin, note, id: null }) + '\n', { mode: 0o600, flag: 'wx' });
    mutationAttempted = true;
    const issued = await call('/admin/api/licenses', {
      note, count: 1, quotaMode: 'none', deviceLimit: 1,
      expiresAt: Math.floor(Date.now() / 1000) + 900,
    }, { admin: true });
    ensure(issued.status === 201 && issued.body.codes?.length === 1, 'fixture_creation_failed');
    const fixture = issued.body.codes[0];
    ensure(UUID.test(fixture.id || '') && typeof fixture.code === 'string', 'invalid_fixture_response');
    fixtureId = fixture.id;
    ensure(!before.has(fixtureId), 'fixture_id_collision');
    fs.writeFileSync(checkpoint, JSON.stringify({ origin, note, id: fixtureId }) + '\n', { mode: 0o600 });
    const device = syntheticDevice();
    const transport = (url, body) => {
      const target = new URL(url);
      ensure(target.origin === origin, 'unexpected_client_origin');
      return call(target.pathname, body);
    };
    const client = new LicenseClient({ serviceUrl: origin, device, transport });
    await client.activate(fixture.code);
    validatePolicy(client);
    ensure(client.session.licenseId === fixtureId, 'fixture_activation_mismatch');
    checks.push('signed activation returns the fixed compatibility policy');

    stage = 'cold configuration recovery';
    const userSource = 'model_reasoning_effort = "ultra"\n\n[mcp_servers.release_check]\ncommand = "synthetic-local-tool"\n';
    const configurations = new Map();
    for (const platform of ['darwin', 'win32']) {
      // Synthetic 2.3.0 configuration: no earlier provider or backup exists.
      const current = injectCodexConfig(userSource, 18921, { platform });
      ensure(EXPECTED_IDS.every(id => !current.includes(`[model_providers.${id}]`)), 'fixture_was_not_cold');
      const fixed = injectCodexConfig(current, 18921, {
        platform, compatibilityProviderIds: client.grant.codexProviderIds,
      });
      verifyConfig(fixed, platform);
      configurations.set(platform, fixed);
    }
    checks.push('macOS and Windows saved-provider lookup recovered without an old config or backup');

    stage = 'signed renewal';
    await wait(3200);
    await client.renew();
    validatePolicy(client);
    checks.push('signed renewal preserves the compatibility policy');

    stage = 'pause and resume recovery';
    for (const [platform, source] of configurations) {
      const restored = restoreCodexConfigContents(source, userSource);
      ensure(!/^\[model_providers\./m.test(restored), 'pause_left_unused_provider');
      configurations.set(platform, restored);
    }
    await wait(3200);
    await client.renew();
    validatePolicy(client);
    for (const [platform, source] of configurations) {
      const resumed = injectCodexConfig(source, 18921, {
        platform, compatibilityProviderIds: client.grant.codexProviderIds,
      });
      verifyConfig(resumed, platform);
      ensure(injectCodexConfig(resumed, 18921, {
        platform, compatibilityProviderIds: client.grant.codexProviderIds,
      }) === resumed, 'repeat_injection_changed_config');
    }
    checks.push('both platform configurations recover after local pause and fresh renewal');
  } catch (error) {
    failure = { stage, reason: safeReason(error) };
  } finally {
    if (mutationAttempted) {
      stage = 'disposable cleanup';
      deadline = Date.now() + 90000;
      let cleanupFailure = null;
      for (const base of [...new Set([origin, AUTHORITY])]) {
        try {
          // Covers an ambiguous create response: identify only this run's
          // random exact note, never a broad name-prefix or customer ID.
          const own = (await rows(base)).filter(row => row.note === note);
          for (const row of own) {
            ensure(UUID.test(row.id || '') && !before.has(row.id), 'unsafe_fixture_cleanup');
            const deleted = await call(`/admin/api/licenses/${row.id}`, undefined, { base, admin: true, method: 'DELETE' });
            ensure([200, 404].includes(deleted.status), 'fixture_cleanup_failed');
          }
          const remaining = await rows(base);
          ensure(!remaining.some(row => row.note === note), 'fixture_still_present');
          after = baseline(remaining);
          cleanupComplete = true;
          checks.push('only this run\'s disposable record was deleted');
          fs.unlinkSync(checkpoint);
          break;
        } catch (error) { cleanupFailure = { stage, reason: safeReason(error) }; }
      }
      if (!cleanupComplete) failure = { ...cleanupFailure, ...(failure ? { previous: failure } : {}) };
    }
    if (before && after) {
      const unchanged = before.size === after.size && [...before].every(([id, hash]) => after.get(id) === hash);
      if (unchanged) checks.push('all pre-existing license settings remain unchanged');
      else failure = { stage: 'baseline comparison', reason: 'existing_license_settings_changed', ...(failure ? { previous: failure } : {}) };
    }
  }
  return {
    origin, startedAt, completedAt: new Date().toISOString(), passed: !failure,
    checks, requests, modelInferenceRequests: 0, customerMessagesSent: 0,
    nativeAppsExecuted: 0, cleanupComplete,
    ...(before ? { existingRecordsBefore: before.size, baselineFingerprint: aggregate(before) } : {}),
    ...(after ? { existingRecordsAfter: after.size, finalFingerprint: aggregate(after) } : {}),
    ...(failure ? { failure } : {}),
    ...(mutationAttempted && !cleanupComplete ? { cleanupCheckpoint: checkpoint } : {}),
  };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const origin = process.argv[2];
  if (!origin) {
    console.log('Usage: node scripts/check-provider-compatibility-release.mjs https://auth.tokenx.dns.army [report.json]');
  } else {
    try {
      ensure([ENTRY, AUTHORITY].includes(origin), 'unexpected_release_origin');
      const adminSecret = process.env.TOKENX_ADMIN_SECRET || JSON.parse(fs.readFileSync(
        path.join(os.homedir(), '.tokenx-admin/cloudflare-secrets.json'), 'utf8',
      )).ADMIN_SECRET;
      const report = await verifyProviderCompatibility({ origin, adminSecret });
      const filename = process.argv[3] ? path.resolve(process.argv[3]) : path.join(ROOT, 'output/provider-compatibility-release-2.3.1.json');
      fs.mkdirSync(path.dirname(filename), { recursive: true });
      fs.writeFileSync(filename, JSON.stringify(report, null, 2) + '\n');
      console.log(JSON.stringify(report));
      if (!report.passed) process.exitCode = 1;
    } catch (error) {
      console.error(JSON.stringify({ passed: false, failure: { stage: 'setup', reason: safeReason(error) } }));
      process.exitCode = 1;
    }
  }
}
