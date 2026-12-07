import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {bundledCreditRates, loadCreditRates, OFFICIAL_RATE_URL, parseOfficialCreditRates, parseRepositoryCreditRates,
  refreshCreditRates, resolveCreditRate} from '../src/credit-rates.js';
import {estimateCreditRecord} from '../src/ai-credits.js';
import {creditModelPriced} from '../src/quota-policy.js';

function setup(t) {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../migrations/0020_credit_rate_catalog.sql', import.meta.url), 'utf8'));
  t.after(() => db.close());
  const prepare = (sql, values = []) => ({
    bind: (...params) => prepare(sql, params),
    first: async () => db.prepare(sql).get(...values) || null,
    run: async () => ({meta: {changes: db.prepare(sql).run(...values).changes}}),
  });
  return {DB: {prepare}};
}

const header = '| Model | Release status | Category | Tier | Threshold (input tokens) | Input | Cached input | Cache write | Output |';
const row = (model, tier = 'Default', threshold = 'Not applicable', rate = '$2') =>
  `| ${model} | GA | Powerful | ${tier} | ${threshold} | ${rate} | $0.10 | Not applicable | $5 |`;
const sampleClaude = [row('Claude Sonnet 4.6')];
const imageMarkdown = `### Image generation models
| Model               | Release status | Text input | Cached text input | Image input | Cached image input | Image output |
| ------------------- | -------------- | ---------: | ----------------: | ----------: | -----------------: | -----------: |
|                     |                |            |                   |             |                    |              |
| GPT Image 2.5 Flare | Public preview |      $5.00 |             $1.25 |       $8.00 |              $2.00 |       $30.00 |
|                     |                |            |                   |             |                    |              |`;
const imageYAML = `# Prices are per 1 million tokens.
- model: GPT Image 2.5 Flare
  provider: openai
  release_status: Public preview
  text_input: $5.00
  cached_text_input: $1.25
  image_input: $8.00
  cached_image_input: $2.00
  image_output: $30.00`;
const xaiHeader = header.replace(' Cache write |','');
const xaiRow = (name='Grok 4.7',tier='Default',threshold='Not applicable',input='$2') =>
  `| ${name} | GA | Versatile | ${tier} | ${threshold} | ${input} | $0.50 | $6 |`;
const source = (rows, claudeRows = sampleClaude, xaiRows = [xaiRow()]) => [
  '# Models and pricing for GitHub Copilot', '1 AI credit = $0.01 USD', 'All prices are **per 1 million tokens**.',
  '### OpenAI', header, '| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: |',
  '| | | | | | | | | |', ...rows,
  '### Anthropic', header, '| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: |',
  ...claudeRows, '### Google', xaiHeader, xaiRow('Gemini 4 Neon'),
  '### xAI',xaiHeader,'| --- | --- | --- | --- | --- | ---: | ---: | ---: |',...xaiRows,'### Moonshot AI',
  imageMarkdown, '## Code completions',
].join('\n');
const overlapRows = ['GPT-6.2 Astra', 'GPT-6.2 Sol', 'GPT-6.1 Sol', 'GPT-6 Luna', 'GPT-6 Sol', 'GPT-6.1 Terra'].map(name => row(name));
function official(markdown) {
  return async (url, options) => {
    assert.equal(url, OFFICIAL_RATE_URL);
    assert.equal(options.redirect, 'manual');
    assert.deepEqual(options.headers, {Accept: 'text/markdown', 'User-Agent': 'TokenX-Copilot-Pricing/1.0'});
    return new Response(markdown, {headers: {'content-type': 'text/markdown; charset=utf-8'}});
  };
}

test('official and closest family quotes are deterministic and prefer exact over dated or proxy quotes', () => {
  const known = resolveCreditRate('openai/GPT-6.2-ASTRA-2026-11-17');
  assert.equal(known.kind, 'proxy'); assert.equal(known.model, 'gpt-6.2-astra');
  assert.equal(resolveCreditRate('openai/GPT-6.2-ASTRA').kind, 'official');
  assert.equal(known.rate.default.input, 8); assert.equal(known.rate.longContext.output, 60);
  assert.equal(resolveCreditRate('gpt-6.3-astra').model, 'gpt-6.2-astra');
  assert.equal(resolveCreditRate('gpt-6.3-sol-20261126').kind, 'proxy');
  assert.equal(resolveCreditRate('gpt-6.3-turbo').model, 'gpt-6.2-sol');
  assert.equal(resolveCreditRate('gpt-7-luna').model, 'gpt-6-luna');
  assert.equal(resolveCreditRate('gpt-4o-mini').model, 'gpt-5.6-luna');
  assert.equal(resolveCreditRate('gpt-7-light').model, 'gpt-6-luna');
  assert.equal(resolveCreditRate('unknown-model'), null);
  assert.equal(resolveCreditRate('__proto__'), null);
  assert.equal(resolveCreditRate('some-provider/gpt-6.2-sol'), null);
  assert.equal(resolveCreditRate('x'.repeat(5000)), null);
  const exact = 'gpt-6.2-astra-2026-11-17';
  const catalog = {models: {...bundledCreditRates.models, [exact]: known.rate}};
  assert.equal(resolveCreditRate(exact, catalog).model, exact);
  assert.equal(resolveCreditRate(exact, catalog).kind, 'official');
});

test('reasoning models use same-size o-series rates first and otherwise fall back to full or mini OpenAI tiers', () => {
  const rate = id => resolveCreditRate(id).rate;
  assert.equal(resolveCreditRate('o1').model, 'gpt-6.2-astra');
  assert.equal(resolveCreditRate('openai/O3-PRO').model, 'gpt-6.2-astra');
  assert.equal(resolveCreditRate('o4-mini-2026-11-17').model, 'gpt-6-luna');
  assert.equal(resolveCreditRate('o4-mini-high').kind, 'proxy');
  const catalog = {models: {...bundledCreditRates.models, o1: rate('gpt-6-astra'), 'o3-mini': rate('gpt-6-luna')}};
  assert.equal(resolveCreditRate('o3-deep-research', catalog).model, 'o1');
  assert.equal(resolveCreditRate('o4-mini', catalog).model, 'o3-mini');
  assert.equal(resolveCreditRate('o3-mini', catalog).kind, 'official');
  assert.equal(resolveCreditRate('o4-mini', {models: {o4: rate('o4'), 'gpt-6-luna': rate('gpt-6-luna')}}).model, 'gpt-6-luna');
  for (const id of ['o0','o3oops','o3-invented','others/o1','anthropic/o3-mini','unknown']) assert.equal(resolveCreditRate(id,catalog), null);
});

test('reads official units and supported provider tables without importing other providers', () => {
  const models = parseOfficialCreditRates(source([
    row('GPT-6.3 Astra', 'Long context', '> 272K', '$16.50'),
    row('GPT-6.3 Astra', 'Default', '≤ 272K', '$8.25'), row('GPT-7 nano'),
  ]));
  assert.deepEqual(Object.keys(models), ['gpt-6.3-astra', 'gpt-7-nano', 'claude-sonnet-4.6','gemini-4-neon','grok-4.7','gpt-image-2.5-flare']);
  assert.deepEqual(models['gpt-6.3-astra'], {contextThreshold: 272000,
    longContext: {input: 16.5, cachedInput: 0.1, cacheWrite: 0, output: 5},
    default: {input: 8.25, cachedInput: 0.1, cacheWrite: 0, output: 5}});
  assert.equal(models['gpt-7-nano'].contextThreshold, null);
});

test('partial data, ambiguous units, unknown tier, changed columns and conflicting rows all fail closed', () => {
  const one = source([row('GPT-7')]);
  for (const input of [one.replace('1 million', '1 billion'), one.replace('$0.01 USD', '$0.1 USD'),
    one.replace('Cached input | Cache write', 'Cached input | Unknown'), one.replace('### Anthropic', 'other'),
    source([row('GPT-7', 'Default', '≤ 272K')]), source([row('GPT-7', 'Fast')]),
    source([row('GPT-7'), row('GPT-7')]), source([row('GPT-7', 'Default', '≤ 272K'), row('GPT-7', 'Long context', '> 300K')]),
    one.replace('$2 |', 'variable |'), one.replace('Not applicable | $5', ' | $5'),
    one.replace('Default | Not applicable', 'Default | 200K')]) {
    assert.throws(() => parseOfficialCreditRates(input), /credit_rate_source_invalid/);
  }
});

test('Flare uses the published image table in Markdown and repository YAML, independently of text prices', async t => {
  const id = 'gpt-image-2.5-flare';
  const expected = {contextThreshold: null, default: {
    input: 5, cachedInput: 1.25, cacheWrite: 0, imageInput: 8, cachedImageInput: 2, output: 30,
  }};
  const published = source(overlapRows);
  assert.deepEqual(bundledCreditRates.models[id], expected);
  assert.deepEqual(parseOfficialCreditRates(published)[id], expected);
  assert.deepEqual(parseRepositoryCreditRates(repositoryYAML, creditVariable, imageYAML)[id], expected);
  assert.equal(parseOfficialCreditRates(published.replace(imageMarkdown, ''))[id], undefined);
  for (const bad of [published.replace('Cached image input', 'Cached input'),
    published.replace('$1.25 |       $8.00', '$1.25 |       missing'), published.replace(imageMarkdown, imageMarkdown + '\n' + imageMarkdown.split('\n')[4])]) {
    assert.throws(() => parseOfficialCreditRates(bad), /source_invalid/);
  }
  for (const bad of [imageYAML.replace('1 million', '1000'), imageYAML.replace('provider: openai', 'provider: other'),
    imageYAML.replace('cached_image_input:', 'other:'), imageYAML.replace('image_output: $30.00', 'image_output: $300/day')]) {
    assert.throws(() => parseRepositoryCreditRates(repositoryYAML, creditVariable, bad), /source_invalid/);
  }
  const env = setup(t);
  const oldModels = {...bundledCreditRates.models};
  delete oldModels[id];
  await env.DB.prepare('INSERT INTO credit_rate_catalog VALUES(1,?,?,?)').bind('pre-images', JSON.stringify(oldModels), 100).run();
  assert.equal(await creditModelPriced(id, env), true);
  assert.equal(await creditModelPriced('gpt-image-new-variant', env), false);
  assert.deepEqual(resolveCreditRate('openai/' + id, await loadCreditRates(env)).rate, expected);
  const revised = published.replace(imageMarkdown, imageMarkdown.replace('$8.00', '$9.50'));
  await refreshCreditRates(env, {now: 200, fetchImpl: official(revised)});
  assert.equal((await loadCreditRates(env)).models[id].default.imageInput, 9.5);
  const missing = await refreshCreditRates(env, {now: 300, fetchImpl: async url => {
    if (url === OFFICIAL_RATE_URL || url.endsWith('/image-models-and-pricing.yml')) return new Response('', {status: 404});
    return new Response(url.endsWith('/product.yml') ? creditVariable : repositoryYAML, {headers: {'content-type': 'text/plain'}});
  }});
  assert.equal(missing.source, 'github-raw');
  assert.ok(missing.diagnostics.some(item => item.source === 'github-raw-images' && item.reason === 'http_404'));
  const retained = await loadCreditRates(env);
  assert.equal(retained.models[id].default.imageInput, 9.5);
  assert.deepEqual(retained.models['gpt-6.3-astra'], bundledCreditRates.models['gpt-6.2-astra']);
  const malformed = await refreshCreditRates(env, {now: 400, fetchImpl: async url => {
    if (url === OFFICIAL_RATE_URL) return new Response('', {status: 403});
    const body = url.endsWith('/product.yml') ? creditVariable
      : url.endsWith('/image-models-and-pricing.yml') ? imageYAML.replace('image_input: $8.00','image_input: unknown')
      : repositoryYAML.replace('input: $8.00','input: $7.00');
    return new Response(body, {headers: {'content-type': 'text/plain'}});
  }});
  assert.ok(malformed.diagnostics.some(item => item.source === 'github-raw-images' && item.reason === 'invalid_document'));
  const refreshed = await loadCreditRates(env);
  assert.equal(refreshed.models[id].default.imageInput, 9.5);
  assert.equal(refreshed.models['gpt-6.3-astra'].default.input, 7);
});

test('refresh promotes a proxy to its exact published price, keeps retired rates, and skips fresh reads', async t => {
  const env = setup(t);
  assert.equal((await loadCreditRates(env)).version, bundledCreditRates.version);
  assert.equal(resolveCreditRate('gpt-6.3-astra', await loadCreditRates(env)).kind, 'proxy');
  const fetchImpl = official(source([...overlapRows, row('GPT-6.3 Astra', 'Default', 'Not applicable', '$7.50')]));
  const updated = await refreshCreditRates(env, {fetchImpl, now: 100});
  assert.equal(updated.status, 'updated');
  assert.match(updated.version, /^github-[a-f0-9]{64}$/);
  const catalog = await loadCreditRates(env);
  assert.equal(catalog.version, updated.version);
  assert.equal(catalog.models['gpt-5.3-codex'].default.output, 14);
  const quote = resolveCreditRate('gpt-6.3-astra', catalog);
  assert.equal(quote.kind, 'official'); assert.equal(quote.rate.default.input, 7.5);
  const fresh = await refreshCreditRates(env, {now: 150, minAgeSeconds: 100, fetchImpl() { throw new Error('unnecessary fetch'); }});
  assert.equal(fresh.status, 'fresh');
  const unchanged = await refreshCreditRates(env, {fetchImpl, now: 300, minAgeSeconds: 100});
  assert.equal(unchanged.status, 'unchanged'); assert.equal(unchanged.version, catalog.version);
});

test('invalid or oversized remote response never replaces the last good snapshot or marks it fresh', async t => {
  const env = setup(t);
  await refreshCreditRates(env, {now: 100, fetchImpl: official(source(overlapRows))});
  const before = await env.DB.prepare('SELECT * FROM credit_rate_catalog').first();
  for (const fetchImpl of [official('incorrect source format'), official(source([])),
    official('X'.repeat(260 * 1024)), async () => new Response('', {status: 503}),
    async () => new Response(source(overlapRows), {headers: {'content-type': 'text/html'}}),
    async () => { throw new Error('timeout'); }]) {
    await assert.rejects(refreshCreditRates(env, {now: 10000, fetchImpl}));
    assert.deepEqual(await env.DB.prepare('SELECT * FROM credit_rate_catalog').first(), before);
  }
});

test('revised prices replace previous rates, retired rows retain their last published price, and a listed dated ID supersedes the proxy', async t => {
  const env = setup(t);
  const dateID = 'gpt-6.2-astra-2026-11-17';
  const fetchRates = (rows, now) => refreshCreditRates(env, {now, fetchImpl: official(source(rows))});
  await fetchRates([row('GPT-6.2 Astra', 'Default', 'Not applicable', '$8')], 100);
  let quote = resolveCreditRate(dateID, await loadCreditRates(env));
  assert.equal(quote.kind, 'proxy'); assert.equal(quote.rate.default.input, 8);
  const changed = await fetchRates([row('GPT-6.2 Astra', 'Default', 'Not applicable', '$7'),
    row('GPT-6.2 Astra-2026-11-17', 'Default', 'Not applicable', '$6')], 200);
  assert.equal(changed.status, 'updated');
  let rates = await loadCreditRates(env);
  assert.equal(resolveCreditRate('gpt-6.2-astra', rates).rate.default.input, 7);
  quote = resolveCreditRate(dateID, rates);
  assert.equal(quote.kind, 'official'); assert.equal(quote.rate.default.input, 6);
  await fetchRates([row('GPT-6.3 Astra')], 300);
  rates = await loadCreditRates(env);
  assert.equal(resolveCreditRate(dateID, rates).rate.default.input, 6);
  assert.equal(resolveCreditRate('gpt-6.2-astra', rates).rate.default.input, 7);
});

test('a slow prior refresh cannot overwrite a newer concurrently accepted official snapshot', async t => {
  const env = setup(t);
  let release, markStarted;
  const started = new Promise(resolve => { markStarted = resolve; });
  const older = refreshCreditRates(env, {now: 100, fetchImpl: async (...args) => {
    markStarted(); await new Promise(resolve => { release = resolve; });
    return official(source([...overlapRows, row('GPT-7 Luna')]))(...args);
  }});
  await started;
  const newer = await refreshCreditRates(env, {now: 101, fetchImpl: official(source([...overlapRows, row('GPT-8 Astra')]))});
  release();
  assert.equal((await older).status, 'superseded');
  const result = await loadCreditRates(env);
  assert.equal(result.version, newer.version); assert.ok(result.models['gpt-8-astra']); assert.ok(!result.models['gpt-7-luna']);
});

const repositoryYAML = `# Prices are per 1 million tokens.
# OpenAI
- model: GPT-6.3 Astra
  provider: openai
  tier: Default
  release_status: GA
  category: Powerful
  threshold: '≤ 272K'
  input: $8.00
  cached_input: $0.40
  output: $40.00
  cache_write: $10.00
- model: GPT-6.3 Astra
  provider: openai
  tier: 'Long context'
  category: Powerful
  release_status: GA
  threshold: '> 272K'
  input: $16.00
  cached_input: $0.80
  output: $60.00
  cache_write: $20.00
# Anthropic
- model: Claude Opus 4.8 (fast mode) (preview)
  provider: anthropic
  release_status: GA
  category: Powerful
  input: $10.00
  cached_input: $1.00
  output: $50.00
  cache_write: $12.50
# Google
- model: Gemini 4 Neon
  provider: google
  release_status: GA
  category: Versatile
  threshold: 'Not applicable'
  tier: Default
  input: $3.00
  cached_input: $0.15
  output: $15.00
# xAI
- model: Grok 4.7
  provider: xai
  release_status: GA
  category: Versatile
  threshold: '≤ 200K'
  tier: Default
  input: $2.00
  cached_input: $0.50
  output: $6.00
- model: Grok 4.7
  provider: xai
  release_status: GA
  category: Versatile
  threshold: '> 200K'
  tier: Long context
  input: $4.00
  cached_input: $1.00
  output: $12.00
# Other
- model: Ignored`;
const creditVariable = "prodname_ai_credits_value: '$0.01 USD'";

test('repository fallback validates the USD conversion, provider, long tier and token units', () => {
  assert.deepEqual(parseRepositoryCreditRates(repositoryYAML, creditVariable, imageYAML), {
    'gpt-6.3-astra': bundledCreditRates.models['gpt-6.2-astra'],
    'claude-opus-4.8-fast': bundledCreditRates.models['claude-opus-4.8-fast'],
    'gemini-4-neon': bundledCreditRates.models['gemini-4-neon'],
    'grok-4.7': bundledCreditRates.models['grok-4.7'],
    'gpt-image-2.5-flare': bundledCreditRates.models['gpt-image-2.5-flare'],
  });
  for (const invalid of [repositoryYAML.replace('1 million', '1000'),repositoryYAML.replace('provider: openai','provider: other'),
    repositoryYAML.replace('> 272K','> 500K'),repositoryYAML.replace('category: Powerful','category: Powerful\n  input: $1')]) {
    assert.throws(() => parseRepositoryCreditRates(invalid, creditVariable, imageYAML), /source_invalid/);
  }
  assert.throws(() => parseRepositoryCreditRates(repositoryYAML, "prodname_ai_credits_value: '$0.02 USD'", imageYAML), /source_invalid/);
});

test('when Docs denies a request the raw repository or official REST mirror can refresh the rates', async t => {
  for (const rawOK of [true, false]) {
    const env = setup(t);
    const attempts = [];
    const result = await refreshCreditRates(env, {now: 100, fetchImpl: async (url, options) => {
      assert.equal(options.redirect, 'manual');
      assert.equal(options.headers['User-Agent'], 'TokenX-Copilot-Pricing/1.0');
      attempts.push(url);
      if (url === OFFICIAL_RATE_URL) return new Response('private body omitted', {status: 403});
      const raw = new URL(url).host === 'raw.githubusercontent.com';
      if (raw && !rawOK) return new Response('', {status: 429});
      return new Response(url.endsWith('product.yml') ? creditVariable : url.endsWith('/image-models-and-pricing.yml') ? imageYAML : repositoryYAML,
        {headers: {'Content-Type': raw ? 'text/plain' : 'application/vnd.github.raw+json'}});
    }});
    assert.equal(result.source, rawOK ? 'github-raw' : 'github-api');
    assert.equal(result.status, 'updated');
    assert.equal(attempts.length, rawOK ? 4 : 5);
    assert.deepEqual(result.diagnostics, rawOK ? [{source:'github-docs',reason:'http_403'}] :
      [{source:'github-docs',reason:'http_403'},{source:'github-raw',reason:'http_429'}]);
    assert.equal((await loadCreditRates(env)).models['gpt-6.3-astra'].longContext.output, 60);
  }
});

test('complete remote failure exposes only safe origin-stage labels and ignores arbitrary response details', async t => {
  const env = setup(t);
  await assert.rejects(refreshCreditRates(env,{now:100,fetchImpl:async url => {
    if (url === OFFICIAL_RATE_URL) return new Response('private error', {headers: {'content-type':'text/html'}});
    if (url.includes('raw.githubusercontent.com')) return new Response(repositoryYAML, {headers:{'content-type':'text/plain','content-length':'9999999'}});
    throw Error('private location or key');
  }}), err => {
    assert.equal(err.code,'credit_rate_refresh_failed');
    assert.deepEqual(err.diagnostics,[{source:'github-docs',reason:'invalid_content_type'},
      {source:'github-raw',reason:'size_limit'},{source:'github-api',reason:'fetch_error'}]);
    return true;
  });
  assert.deepEqual(await loadCreditRates(env),bundledCreditRates);
});

test('Claude routing aliases are accounted by vendor, family, deployment tier and individual input size', () => {
  const quote = id => resolveCreditRate(id);
  for (const id of ['claude-sonnet-4.6', 'claude-sonnet-4-6', 'anthropic/claude-4-6-sonnet']) {
    assert.equal(quote(id).kind, 'official');
    assert.equal(quote(id).model, 'claude-sonnet-4.6');
  }
  assert.equal(quote('claude-sonnet-4-6-20260101').kind, 'proxy');
  assert.equal(quote('claude-sonnet-5.8').model, 'claude-sonnet-5.5');
  assert.equal(quote('anthropic:claude-haiku-6').model, 'claude-haiku-5.5');
  assert.equal(quote('claude-opus-4-8-fast-mode-preview').model, 'claude-opus-4.8-fast');
  assert.equal(quote('claude-opus-6-fast').model, 'claude-opus-4.8-fast');
  assert.equal(quote('claude-opus-6').model, 'claude-opus-5.5');
  for (const id of ['gemini-3.5-pro', 'openai/claude-sonnet-5', 'anthropic/gpt-6-astra',
    'claude-sonnet-99-fast', 'claude-internal-preview', 'claude-sonnet-kb-123456-234567']) assert.equal(quote(id), null);
  const cost = (model,inputTokens) => estimateCreditRecord({model,inputTokens,outputTokens:0,cachedInputTokens:0,cacheWriteTokens:0}).microcredits;
  assert.equal(cost('claude-haiku-5-5',100000), 1000000);
  assert.equal(cost('claude-haiku-5-5',100001), 5000050);
  assert.equal(cost('claude-opus-4-8-fast',100000), 100000000);
});

test('both markdown/YAML provider sections are required with complete long and fast mode data', () => {
  const anth = [row('Claude Haiku 5.5','Default','≤ 100K','$0.10'),row('Claude Haiku 5.5','Long context','> 100K','$0.50'),
    row('Claude Opus 4.8 (fast mode) (preview)','Default','Not applicable','$10.00')];
  const actual = parseOfficialCreditRates(source(overlapRows, anth));
  assert.equal(actual['claude-opus-4.8-fast'].default.input, 10);
  assert.equal(actual['claude-haiku-5.5'].longContext.input, .5);
  assert.equal(actual['claude-haiku-5.5'].contextThreshold, 100000);
  for (const bad of [source(overlapRows,[]),source(overlapRows,[anth[0]]),source(overlapRows,[row('GPT-7')]),
    source([row('Claude Sonnet 5')],anth),source(overlapRows, anth).split('### Google')[0]]) {
    assert.throws(() => parseOfficialCreditRates(bad), /source_invalid/);
  }
  for (const bad of [repositoryYAML.replace('provider: anthropic','provider: openai'),
    repositoryYAML.replace('  input: $10.00','  threshold: "> 200K"\n  input: $10.00'),
    repositoryYAML.replace('# Anthropic','# Other'),repositoryYAML.split('# Google')[0]]) {
    assert.throws(() => parseRepositoryCreditRates(bad,creditVariable,imageYAML), /source_invalid/);
  }
});

test('Grok uses official xAI token prices, context tiers, dated aliases and vendor-scoped fallbacks',()=>{
  const quote=id=>resolveCreditRate(id);
  assert.equal(quote('xai/Grok-4-7').kind,'official');
  assert.equal(quote('grok-4.7-2026-11-17').kind,'proxy');
  assert.equal(quote('grok-4.8').model,'grok-4.7');
  assert.equal(quote('grok-code-fast-1').model,'grok-4.7');
  for(const id of ['openai/grok-4.7','anthropic/grok-4.7','xai/gpt-6-astra','grok-internal','other/grok-4.7'])assert.equal(quote(id),null);
  assert.equal(resolveCreditRate('grok-5',{models:{'gpt-6-astra':bundledCreditRates.models['gpt-6-astra']}}),null);
  const record={model:'grok-4.7',inputTokens:200000,outputTokens:100,cachedInputTokens:10000,cacheWriteTokens:0};
  assert.equal(estimateCreditRecord(record).microcredits,38560000);
  assert.equal(estimateCreditRecord({...record,inputTokens:200001}).microcredits,77120400);
});

test('missing xAI source rows or incomplete context tiers keep the prior source invalid',()=>{
  const grok=[xaiRow('Grok 4.7','Default','≤ 200K'),xaiRow('Grok 4.7','Long context','> 200K','$4')];
  const parsed=parseOfficialCreditRates(source(overlapRows,sampleClaude,grok));
  assert.equal(parsed['grok-4.7'].default.cacheWrite,0);
  assert.equal(parsed['grok-4.7'].contextThreshold,200000);
  assert.equal(parsed['grok-4.7'].longContext.input,4);
  for(const bad of [source(overlapRows,sampleClaude,[]),source(overlapRows,sampleClaude,[grok[0]]),
    source(overlapRows,sampleClaude,[xaiRow('GPT-8')]), source(overlapRows,sampleClaude,grok).replace('### xAI','### Other'),
    repositoryYAML.replace('provider: xai','provider: other')]){
    assert.throws(()=>bad.startsWith('# Prices')?parseRepositoryCreditRates(bad,creditVariable,imageYAML):parseOfficialCreditRates(bad));
  }
});

test('Gemini prices use official Google rows and never borrow OpenAI, Claude or unrelated Gemini families',async t=>{
  const quote=id=>resolveCreditRate(id);
  assert.equal(quote('google/Gemini-4-Neon').kind,'official');
  assert.equal(quote('gemini-4-neon-2026-12-01').kind,'proxy');
  assert.equal(quote('gemini-4.1-neon').model,'gemini-4-neon');
  assert.equal(quote('gemini-3.8-flash').rate.default.input,.75);
  for(const id of ['openai/gemini-4-neon','google/gpt-6-astra','gemini-4-unknown','gemini-internal','gemini-4-neon@high']) assert.equal(quote(id),null);
  assert.equal(resolveCreditRate('gemini-4-neon',{models:{'gpt-6-astra':bundledCreditRates.models['gpt-6-astra']}}),null);
  const record={model:'gemini-4-neon',inputTokens:100000,outputTokens:1000,cachedInputTokens:10000,cacheWriteTokens:0};
  assert.equal(estimateCreditRecord(record).microcredits,28650000);
  const marked=repositoryYAML.replace('Gemini 4 Neon','Gemini 4 Neon[^gemini-promo]');
  assert.deepEqual(parseRepositoryCreditRates(marked,creditVariable)['gemini-4-neon'],bundledCreditRates.models['gemini-4-neon']);
  for(const bad of [repositoryYAML.replace('provider: google','provider: openai'),repositoryYAML.replace('# Google','# Unknown'),source(overlapRows).replace('### Google','### Unknown')]){
    assert.throws(()=>bad.startsWith('# Prices')?parseRepositoryCreditRates(bad,creditVariable):parseOfficialCreditRates(bad),/source_invalid/);
  }
  const env=setup(t),oldModels={...bundledCreditRates.models};
  for(const id of Object.keys(oldModels))if(id.startsWith('gemini-'))delete oldModels[id];
  await env.DB.prepare('INSERT INTO credit_rate_catalog VALUES(1,?,?,?)').bind('pre-antigravity',JSON.stringify(oldModels),100).run();
  assert.equal(await creditModelPriced('gemini-4-neon',env),true);
  assert.equal((await loadCreditRates(env)).models['gemini-4-neon'].default.output,15);
});

test('a fresh saved OpenAI-only snapshot gains Claude rates ahead of the next scheduled refresh, with a new guarded version', async t => {
  const env=setup(t);
  const oldModels = Object.fromEntries(Object.entries(bundledCreditRates.models).filter(([id])=>!id.startsWith('claude-')));
  oldModels['gpt-6.2-sol']={...oldModels['gpt-6.2-sol'],default:{...oldModels['gpt-6.2-sol'].default,input:1.6}};
  await env.DB.prepare('INSERT INTO credit_rate_catalog VALUES(1,?,?,?)').bind('github-2026-11-26',JSON.stringify(oldModels),100).run();
  const [a,b,c]=await Promise.all([loadCreditRates(env),loadCreditRates(env),creditModelPriced('claude-opus-4-8-fast',env)]);
  assert.equal(c,true);
  assert.equal(a.version,b.version);
  assert.match(a.version,/^github-[a-f0-9]{64}$/);
  assert.equal(a.models['gpt-6.2-sol'].default.input,1.6);
  const row=await env.DB.prepare('SELECT * FROM credit_rate_catalog WHERE id=1').first();
  assert.equal(row.checked_at,100);assert.equal(row.version,a.version);assert.deepEqual(JSON.parse(row.models_json),a.models);
  const fresh=await refreshCreditRates(env,{now:105,minAgeSeconds:60,fetchImpl(){throw Error('unexpected network read');}});
  assert.equal(fresh.version,a.version);assert.equal(fresh.status,'fresh');
});
