import bundled from '../../shared/ai-credit-pricing.json' with {type: 'json'};

export const bundledCreditRates = bundled;
export const OFFICIAL_RATE_URL = 'https://docs.github.com/api/article/body?pathname=/en/copilot/reference/copilot-billing/models-and-pricing';
const MAX_DOCUMENT_BYTES = 256 * 1024;
const MAX_MODELS = 512;
const COLUMNS = ['model', 'release status', 'category', 'tier', 'threshold (input tokens)', 'input', 'cached input', 'cache write', 'output'];
const IMAGE_COLUMNS = ['model', 'release status', 'text input', 'cached text input', 'image input', 'cached image input', 'image output'];
class SourceError extends Error {
  constructor(reason) { super('credit_rate_source_invalid'); this.reason = reason; }
}
const invalid = () => { throw new SourceError('invalid_document'); };

function normalizedModel(id) {
  if (typeof id !== 'string' || id.length > 160) return '';
  const raw = id.trim().toLowerCase();
  const provider = /^(openai|anthropic|xai|google)[/:](.+)$/.exec(raw);
  const name = provider ? provider[2] : raw;
  const vendor = name.startsWith('claude-') ? 'anthropic' : name.startsWith('grok-') ? 'xai' : name.startsWith('gemini-') ? 'google' : 'openai';
  if (provider && provider[1] !== vendor) return '';
  if (vendor === 'xai') return name.replace(/^(grok-\d{1,3})-(\d{1,2})(?=-|$)/, '$1.$2');
  if (!name.startsWith('claude-')) return name;
  // Copilot spells Claude versions both 4.6 and 4-6. Do not change dates or
  // map distinct service tiers (especially fast mode) to the normal price.
  return name.replace(/^claude-(\d{1,2})(?:[.-](\d{1,2}))?-(sonnet|haiku|opus|fable)(?=-|$)/,
    (_, major, minor, family) => 'claude-' + family + '-' + major + (minor ? '.' + minor : ''))
    .replace(/^(claude-(?:sonnet|haiku|opus|fable)-\d{1,2})-(\d{1,2})(?=-|$)/, '$1.$2')
    .replace(/-fast(?:-mode)?(?:-preview)?$/, '-fast');
}

function modelFamily(id) {
  const gemini = /^gemini-(\d{1,3})(?:\.(\d{1,3}))?-(neon|argon|carbon|hydrogen|pro|flash|flash-lite)(?:-(?:preview|exp))?$/.exec(id);
  if (gemini) return {series:'gemini',family:gemini[3],generation:Number(gemini[1]),revision:Number(gemini[2]||0)};
  const grokCode = /^grok-code-fast-(\d{1,3})$/.exec(id);
  if (grokCode) return {series:'grok',family:'code',generation:Number(grokCode[1]),revision:0};
  const grok = /^grok-(\d{1,3})(?:\.(\d{1,3}))?(?:-(fast|mini|code|reasoning|non-reasoning|preview)(?:-(reasoning|non-reasoning))?)?$/.exec(id);
  if (grok) return {series:'grok',family:['fast','mini','code'].includes(grok[3]) ? grok[3] : 'standard',
    generation:Number(grok[1]),revision:Number(grok[2] || 0)};
  const claude = /^claude-(sonnet|haiku|opus|fable)-(\d{1,2})(?:\.(\d{1,2}))?(-fast)?$/.exec(id);
  if (claude) return {series: 'claude', family: claude[1], generation: Number(claude[2]),
    revision: Number(claude[3] || 0), fast: Boolean(claude[4])};
  const reasoning = /^o([1-9]\d{0,2})(?:-(mini|pro|preview|deep-research))?(?:-(high|deep-research))?$/.exec(id);
  if (reasoning) return {series: 'o', generation: Number(reasoning[1]), revision: 0,
    family: reasoning[2] === 'mini' ? 'mini' : 'astra'};
  const match = /^gpt-(\d{1,3})(?:\.(\d{1,3}))?(?:o)?(?:-([a-z0-9]+(?:-[a-z0-9]+)*))?$/.exec(id);
  if (!match) return null;
  const suffix = (match[3] || '').split('-');
  const groups = [
    ['astra', 'pro'], ['nano'], ['mini', 'luna', 'light', 'lite'], ['codex'], ['terra'], ['sol'],
  ];
  const family = groups.find(group => group.some(word => suffix.includes(word)))?.[0] || 'sol';
  return {series: 'gpt', generation: Number(match[1]), revision: Number(match[2] || 0), family};
}

function referenceDistance(target, candidate) {
  const nearbyVersion = Math.abs(candidate.generation - target.generation) * 1000 + Math.abs(candidate.revision - target.revision);
  if (target.series === 'gemini' || candidate.series === 'gemini') {
    return target.series === candidate.series && target.family === candidate.family ? nearbyVersion : Infinity;
  }
  if (target.series === 'grok' || candidate.series === 'grok') {
    if (target.series !== candidate.series) return Infinity;
    return target.family === candidate.family ? nearbyVersion
      : 1000000 + 999999 - candidate.generation * 1000 - candidate.revision;
  }
  if (target.series === 'claude' || candidate.series === 'claude') {
    return target.series === candidate.series && target.family === candidate.family && target.fast === candidate.fast
      ? nearbyVersion : Infinity;
  }
  if (target.series === 'o') {
    // o-series and GPT generation numbers describe different release lines.
    // Match reasoning/mini size within the o-series first. For a missing size
    // use the newest Astra (full reasoning) or Luna/mini reference price.
    const sameSize = candidate.family === target.family;
    if (candidate.series === 'o') return (sameSize ? 0 : 2000000) + nearbyVersion;
    const rank = sameSize ? 1 : candidate.family === 'sol' ? 3 : 4;
    return rank * 1000000 + (999999 - candidate.generation * 1000 - candidate.revision);
  }
  if (candidate.series !== 'gpt') return Infinity;
  const familyRank = candidate.family === target.family ? 0 : candidate.family === 'sol' ? 1 : 2;
  return familyRank * 1000000 + nearbyVersion;
}

export function resolveCreditRate(model, catalog = bundledCreditRates) {
  const id = normalizedModel(model);
  if (Object.hasOwn(catalog.models, id)) {
    return {kind: 'official', model: id, rate: catalog.models[id]};
  }
  const withoutDate = id.replace(/-(?:20\d\d-\d\d-\d\d|20\d{6})$/, '');
  if (Object.hasOwn(catalog.models, withoutDate)) {
    // GitHub publishes the family price. Preserve this as a proxy quote until
    // it lists a separate price for this particular dated model snapshot.
    return {kind: 'proxy', model: withoutDate, rate: catalog.models[withoutDate]};
  }
  const target = modelFamily(withoutDate);
  if (!target) return null;
  let nearest = null;
  for (const key of Object.keys(catalog.models).sort()) {
    const candidate = modelFamily(key);
    if (!candidate) continue;
    const distance = referenceDistance(target, candidate);
    if (distance < (nearest?.distance ?? Infinity)) nearest = {key, distance};
  }
  return nearest && {kind: 'proxy', model: nearest.key, rate: catalog.models[nearest.key]};
}

function usd(cell, optional = false) {
  if (optional && cell.toLowerCase() === 'not applicable') return 0;
  if (!/^\$\d{1,5}(?:\.\d{1,9})?$/.test(cell)) invalid();
  return Number(cell.slice(1));
}

function threshold(cell, isLong) {
  if (!isLong && cell.toLowerCase() === 'not applicable') return null;
  const matched = /^(≤|<=|>)\s*(\d+(?:\.\d+)?)\s*([KM]?)$/i.exec(cell.replaceAll(',', ''));
  if (!matched || (matched[1] === '>') !== isLong) invalid();
  const count = Number(matched[2]) * ({'': 1, K: 1000, M: 1000000})[matched[3].toUpperCase()];
  if (!Number.isSafeInteger(count) || count <= 0 || count > 100000000) invalid();
  return count;
}

export function parseOfficialCreditRates(document) {
  if (!/per 1 million tokens/i.test(document) || !/1 AI credit\s*=\s*\$0\.01 USD/i.test(document)) invalid();
  const headings = [...document.matchAll(/^#{1,3}\s+(.+?)\s*$/gm)];
  const models = {};
  for (const provider of ['openai', 'anthropic', 'google', 'xai', 'image generation models']) {
    const start = headings.findIndex(h => h[1].toLowerCase() === provider);
    if (provider === 'image generation models' && start === -1) continue;
    if (start < 0 || (provider !== 'image generation models' && !headings[start + 1])) invalid();
    const section = document.slice(headings[start].index, headings[start + 1]?.index);
    Object.assign(models, parseMarkdownTable(section, provider));
  }
  return models;
}

function parseMarkdownTable(section, provider) {
  const rows = section.split(/\r?\n/).map(line => line.trim()).filter(line => line.startsWith('|'))
    .map(line => line.slice(1, line.endsWith('|') ? -1 : undefined).split('|').map(cell => cell.trim()));
  const header = rows.shift()?.map(cell => cell.toLowerCase());
  const image = provider === 'image generation models';
  const columns = image ? IMAGE_COLUMNS : ['xai','google'].includes(provider) ? COLUMNS.filter(column => column !== 'cache write') : COLUMNS;
  if (!header || header.length !== columns.length || columns.some(column => !header.includes(column))) invalid();
  const records = [];
  for (const row of rows) {
    if (row.length !== header.length) invalid();
    if (row.every(cell => !cell) || row.every(cell => /^:?-+:?$/.test(cell))) continue;
    const record = Object.fromEntries(header.map((key, i) => [key, row[i]]));
    if (['xai','google'].includes(provider)) record['cache write'] = 'Not applicable';
    records.push(record);
  }
  return image ? parseImageRateRows(records) : parseRateRows(records, provider);
}

function parseImageRateRows(records) {
  const models = {};
  if (!records.length || records.length > MAX_MODELS) invalid();
  for (const row of records) {
    if (!IMAGE_COLUMNS.every(key => typeof row[key] === 'string' && row[key])) invalid();
    const id = row.model.toLowerCase().replace(/\s+/g, '-');
    if (!/^gpt-image-[a-z0-9][a-z0-9.-]{0,100}$/.test(id) || Object.hasOwn(models, id)) invalid();
    models[id] = {contextThreshold: null, default: {
      input: usd(row['text input']), cachedInput: usd(row['cached text input']), cacheWrite: 0,
      imageInput: usd(row['image input']), cachedImageInput: usd(row['cached image input']), output: usd(row['image output']),
    }};
  }
  return models;
}

function parseRateRows(records, provider) {
  const entries = new Map();
  for (const fields of records) {
    if (!COLUMNS.every(key => typeof fields[key] === 'string' && fields[key])) invalid();
    let name = fields.model.toLowerCase().replace(/\[\^[a-z0-9_-]+\]$/,'');
    if (provider === 'anthropic') {
      if (!name.startsWith('claude ')) invalid();
      name = name.replace(/ \(fast mode\)(?: \(preview\))?$/, ' fast');
    } else if (provider === 'xai') {
      if (!/^grok[- ](?:\d|code[- ]fast[- ]\d)/.test(name)) invalid();
    } else if (provider === 'google') {
      if (!/^gemini[- ]\d/.test(name)) invalid();
    } else if (!/^(?:gpt[- ]|o[1-9]\d*(?:[- ]|$))/.test(name)) invalid();
    const id = normalizedModel(name.replace(/\s+/g, '-'));
    if (!/^[a-z0-9][a-z0-9.-]{0,100}$/.test(id) || id.startsWith('gpt-image-')) invalid();
    if (!['default', 'long context'].includes(fields.tier.toLowerCase())) invalid();
    const isLong = fields.tier.toLowerCase() === 'long context';
    const boundary = threshold(fields['threshold (input tokens)'], isLong);
    const entry = entries.get(id) || {contextThreshold: boundary};
    const slot = isLong ? 'longContext' : 'default';
    if (entry[slot] || entry.contextThreshold !== boundary) invalid();
    entry[slot] = {input: usd(fields.input), cachedInput: usd(fields['cached input']),
      cacheWrite: usd(fields['cache write'], true), output: usd(fields.output)};
    entries.set(id, entry);
  }
  if (entries.size < 1 || entries.size > MAX_MODELS) invalid();
  for (const entry of entries.values()) {
    if (!entry.default || (entry.contextThreshold !== null) !== Boolean(entry.longContext)) invalid();
  }
  return Object.fromEntries(entries);
}

// The repository table is flat YAML with quoted or plain single-line scalars.
// Parse only the supported provider sections and schema; do not interpret YAML tags,
// aliases, includes or defaults. A format change keeps the last accepted table.
export function parseRepositoryCreditRates(document, variables, images = null) {
  if (!/^# Prices are per 1 million tokens\.\s*$/m.test(document)) invalid();
  const creditUnits = variables.split(/\r?\n/).filter(line => /^prodname_ai_credits_value:/.test(line));
  if (creditUnits.length !== 1 || !/^prodname_ai_credits_value:\s*(['"]?)\$0\.01 USD\1\s*$/.test(creditUnits[0])) invalid();
  const models = {};
  for (const provider of ['OpenAI', 'Anthropic', 'Google', 'xAI']) {
    const body = new RegExp('^# ' + provider + '[ \\t]*\\r?\\n([\\s\\S]*?)^# [A-Za-z]', 'm').exec(document)?.[1];
    Object.assign(models, parseRepositoryTable(body, provider.toLowerCase()));
  }
  return images === null ? models : {...models, ...parseRepositoryImageRates(images)};
}

function parseRepositoryImageRates(images) {
  if (!/^# Prices are per 1 million tokens\.\s*$/m.test(images)) invalid();
  const imageRows = readRepositoryRows(images.split(/\r?\n/).filter(line => !line.startsWith('#')).join('\n'));
  return parseImageRateRows(imageRows.map(fields => {
    if (fields.provider !== 'openai') invalid();
    return Object.fromEntries(IMAGE_COLUMNS.map(key => [key, fields[key.replaceAll(' ', '_')]]));
  }));
}

function readRepositoryRows(body) {
  if (!body) invalid();
  const records = [];
  let current;
  for (const line of body.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const field = /^(- |  )([a-z_]+):[ \t]*(.+?)\s*$/.exec(line);
    if (!field) invalid();
    const [, indent, key, scalar] = field;
    if (indent === '- ') { current = Object.create(null); records.push(current); }
    if (!current || Object.hasOwn(current, key)) invalid();
    current[key] = scalar.replace(/^(['"])(.*)\1$/, '$2');
  }
  return records;
}

function parseRepositoryTable(body, provider) {
  return parseRateRows(readRepositoryRows(body).map(fields => {
    if (fields.provider !== provider) invalid();
    if (['xai','google'].includes(provider) && !Object.hasOwn(fields,'cache_write')) fields.cache_write = 'Not applicable';
    // GitHub's Anthropic YAML omits both fields for a single untiered rate.
    if (provider === 'anthropic' && !Object.hasOwn(fields, 'tier') && !Object.hasOwn(fields, 'threshold')) {
      fields.tier = 'Default';
      fields.threshold = 'Not applicable';
    }
    return {model: fields.model, 'release status': fields.release_status, category: fields.category,
      tier: fields.tier, 'threshold (input tokens)': fields.threshold, input: fields.input,
      'cached input': fields.cached_input, 'cache write': fields.cache_write, output: fields.output};
  }), provider);
}

async function readDocument(response, allowedTypes) {
  const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  let reason;
  if (response.status !== 200) reason = `http_${response.status}`;
  else if (!allowedTypes.includes(type)) reason = 'invalid_content_type';
  else if (!response.body) reason = 'invalid_document';
  else if (Number(response.headers.get('content-length') || 0) > MAX_DOCUMENT_BYTES) reason = 'size_limit';
  if (reason) {
    await response.body?.cancel().catch(() => {});
    throw new SourceError(reason);
  }
  const reader = response.body.getReader();
  const decode = new TextDecoder('utf-8', {fatal: true});
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_DOCUMENT_BYTES) throw new SourceError('size_limit');
      chunks.push(decode.decode(value, {stream: true}));
    }
    chunks.push(decode.decode());
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
  return chunks.join('');
}

const REPOSITORY_TABLE = 'data/tables/copilot/models-and-pricing.yml';
const IMAGE_TABLE = 'data/tables/copilot/image-models-and-pricing.yml';
const PRODUCT_VARIABLES = 'data/variables/product.yml';
const repositories = [
  {source: 'github-raw', base: 'https://raw.githubusercontent.com/github/docs/main/', accept: 'text/plain'},
  {source: 'github-api', base: 'https://api.github.com/repos/github/docs/contents/', accept: 'application/vnd.github.raw+json'},
];

async function readPublishedRates(fetchImpl) {
  const diagnostics = [];
  function reject(source, error) {
    const aborted = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    const reason = error instanceof SourceError ? error.reason : aborted ? 'timeout' : 'fetch_error';
    diagnostics.push({source, reason});
  }
  async function document(url, accept, allowedTypes, signal) {
    const response = await fetchImpl(url, {headers: {Accept: accept, 'User-Agent': 'TokenX-Copilot-Pricing/1.0'},
      redirect: 'manual', signal});
    return readDocument(response, allowedTypes);
  }
  try {
    const body = await document(OFFICIAL_RATE_URL, 'text/markdown', ['text/markdown', 'text/plain'], AbortSignal.timeout(6000));
    return {published: parseOfficialCreditRates(body), source: 'github-docs', diagnostics};
  } catch (error) { reject('github-docs', error); }
  for (const {source, base, accept} of repositories) {
    try {
      const signal = AbortSignal.timeout(6500);
      const types = ['text/plain', accept];
      const table = await document(base + REPOSITORY_TABLE, accept, types, signal);
      const variables = await document(base + PRODUCT_VARIABLES, accept, types, signal);
      const published = parseRepositoryCreditRates(table, variables);
      // The image table is a separate publication. Keep the last accepted
      // image rates when it cannot be fetched, and refresh verified text rows.
      try {
        const images = await document(base + IMAGE_TABLE, accept, types, signal);
        Object.assign(published, parseRepositoryImageRates(images));
      }
      catch (error) { reject(source + '-images', error); }
      return {published, source, diagnostics};
    } catch (error) { reject(source, error); }
  }
  throw Object.assign(new Error('credit_rate_refresh_failed'), {code: 'credit_rate_refresh_failed', diagnostics});
}

async function savedRates(env) {
  return env.DB.prepare('SELECT version, models_json, checked_at FROM credit_rate_catalog WHERE id = 1').first();
}

export async function loadCreditRates(env) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const row = await savedRates(env);
    if (!row) return bundledCreditRates;
    const stored = JSON.parse(row.models_json);
    const missingSeed = Object.keys(bundledCreditRates.models).some(id => !Object.hasOwn(stored, id));
    if (!missingSeed) return {...bundledCreditRates, models: stored, version: row.version,
      retrievedAt: new Date(row.checked_at * 1000).toISOString().slice(0, 10)};
    // An old live snapshot has an independent version used by D1's receipt
    // guards. Persist the combined table/version together before quoting any
    // newly supported model. The accepted live prices always win on overlap.
    const models = {...bundledCreditRates.models, ...stored};
    const json = JSON.stringify(ordered(models));
    const version = await catalogVersion(json);
    const saved = await env.DB.prepare(`UPDATE credit_rate_catalog SET version=?,models_json=?
      WHERE id=1 AND version=? AND checked_at=?`).bind(version,json,row.version,row.checked_at).run();
    if (saved.meta.changes) return {...bundledCreditRates, models, version,
      retrievedAt: new Date(row.checked_at * 1000).toISOString().slice(0, 10)};
  }
  throw new Error('credit_rate_catalog_busy');
}

const ordered = models => Object.fromEntries(Object.keys(models).sort().map(id => {
  const {contextThreshold, default: standard, longContext} = models[id];
  return [id, {contextThreshold, default: standard, ...(longContext ? {longContext} : {})}];
}));

async function catalogVersion(json) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(json)));
  return 'github-' + Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function refreshCreditRates(env, {fetchImpl = fetch, now = Math.floor(Date.now() / 1000), minAgeSeconds = 0} = {}) {
  const row = await savedRates(env);
  if (row && row.checked_at + minAgeSeconds > now) return {status: 'fresh', version: (await loadCreditRates(env)).version};
  const previous = row ? JSON.parse(row.models_json) : bundledCreditRates.models;
  const {published, source, diagnostics} = await readPublishedRates(fetchImpl);
  // Keep the last official rate for historical/retired model IDs omitted today.
  const merged = {...bundledCreditRates.models, ...previous, ...published};
  if (Object.keys(merged).length > MAX_MODELS) invalid();
  const json = JSON.stringify(ordered(merged));
  const changed = json !== JSON.stringify(ordered(previous));
  const version = changed ? await catalogVersion(json) : row?.version || bundledCreditRates.version;
  const saved = await env.DB.prepare(`INSERT INTO credit_rate_catalog(id, version, models_json, checked_at) VALUES(1,?,?,?)
    ON CONFLICT(id) DO UPDATE SET version=excluded.version, models_json=excluded.models_json, checked_at=excluded.checked_at
    WHERE credit_rate_catalog.checked_at < excluded.checked_at AND credit_rate_catalog.version = ?`)
    .bind(version, json, now, row?.version || bundledCreditRates.version).run();
  if (!saved.meta.changes) return {status: 'superseded', version: (await savedRates(env)).version};
  return {status: changed ? 'updated' : 'unchanged', version, publishedModels: Object.keys(published).length, source, diagnostics};
}
