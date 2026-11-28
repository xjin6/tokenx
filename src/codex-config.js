const DEFAULT_CONTEXT_WINDOW = 1_000_000;
const DEFAULT_AUTO_COMPACT_TOKEN_LIMIT = 900_000;
const TOKENX_DEFAULT_COMMENT = "TokenX default";
const { MCP_SERVER_NAME } = require("./codex-image-mcp");
const IMAGE_MCP_MARKER = "# TokenX managed image tool";
const IMAGE_MCP_FIELDS = new Set(["command", "args", "startup_timeout_sec", "tool_timeout_sec"]);
const UTF8_BOM = "\uFEFF";
const MAX_COMPATIBILITY_PROVIDERS = 8;
const RESERVED_PROVIDER_IDS = new Set([
  "tokenx", "openai", "ollama", "lmstudio", "amazon-bedrock",
  "__proto__", "prototype", "constructor",
]);

function sourceText(source) {
  if (Buffer.isBuffer(source)) return source.toString("utf8");
  return String(source || "");
}

function withoutBom(source) {
  const text = sourceText(source);
  return text.startsWith(UTF8_BOM)
    ? { bom: UTF8_BOM, body: text.slice(1) }
    : { bom: "", body: text };
}

function detectNewline(source) {
  const match = source.match(/\r\n|\n|\r/);
  return match ? match[0] : "\n";
}

function linesWithOffsets(source) {
  const lines = [];
  let start = 0;
  while (start < source.length) {
    const newline = source.indexOf("\n", start);
    const end = newline === -1 ? source.length : newline + 1;
    let contentEnd = newline === -1 ? end : newline;
    if (contentEnd > start && source[contentEnd - 1] === "\r") contentEnd -= 1;
    lines.push({ start, end, text: source.slice(start, contentEnd) });
    start = end;
  }
  return lines;
}

function parseTableHeader(line) {
  let index = 0;
  while (index < line.length && /[ \t]/.test(line[index])) index += 1;
  if (line[index] !== "[") return null;

  const arrayTable = line[index + 1] === "[";
  const openingLength = arrayTable ? 2 : 1;
  const contentStart = index + openingLength;
  index = contentStart;
  let quote = null;
  let escaped = false;

  for (; index < line.length; index += 1) {
    const char = line[index];
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (char === "'") quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }

    const closes = arrayTable
      ? char === "]" && line[index + 1] === "]"
      : char === "]";
    if (!closes) continue;

    const contentEnd = index;
    index += arrayTable ? 2 : 1;
    const rest = line.slice(index).trimStart();
    if (rest && !rest.startsWith("#")) return null;
    return {
      arrayTable,
      path: line.slice(contentStart, contentEnd),
    };
  }
  return null;
}

function neutralState(state) {
  return state.string === null && state.squareDepth === 0 && state.curlyDepth === 0;
}

// Parse only TOML key paths, never values. This also recognizes occupied
// provider IDs expressed through dotted keys or an inline-table assignment.
function keyPath(source, assignment = false) {
  const parts = [];
  let index = 0;
  while (index < source.length && parts.length < 64) {
    while (/[ \t]/.test(source[index] || "\n")) index++;
    const start = index;
    if (source[index] === '"' || source[index] === "'") {
      const quote = source[index++];
      let escaped = false;
      while (index < source.length) {
        const char = source[index++];
        if (quote === '"' && escaped) { escaped = false; continue; }
        if (quote === '"' && char === "\\") { escaped = true; continue; }
        if (char === quote) break;
      }
      if (source[index - 1] !== quote || index <= start + 1) return null;
      const text = source.slice(start, index);
      try { parts.push(quote === '"' ? JSON.parse(text) : text.slice(1, -1)); }
      catch { return null; }
    } else {
      while (/[A-Za-z0-9_-]/.test(source[index] || "\n")) index++;
      if (index === start) return null;
      parts.push(source.slice(start, index));
    }
    while (/[ \t]/.test(source[index] || "\n")) index++;
    if (assignment && source[index] === "=") return { parts, valueOffset: index + 1 };
    if (!assignment && index === source.length) return { parts };
    if (source[index++] !== ".") return null;
  }
  return null;
}

// Track just enough TOML lexical state to distinguish real statements from
// header-looking text inside multiline strings, arrays, and inline tables.
function scanTomlLine(line, state) {
  let index = 0;
  while (index < line.length) {
    const char = line[index];

    if (state.string === "multiline-basic") {
      if (char === "\\") {
        index += 2;
        continue;
      }
      if (line.startsWith('"""', index)) {
        while (line[index] === '"') index += 1;
        state.string = null;
        continue;
      }
      index += 1;
      continue;
    }
    if (state.string === "multiline-literal") {
      if (line.startsWith("'''", index)) {
        while (line[index] === "'") index += 1;
        state.string = null;
        continue;
      }
      index += 1;
      continue;
    }
    if (state.string === "basic") {
      if (char === "\\") index += 2;
      else {
        if (char === '"') state.string = null;
        index += 1;
      }
      continue;
    }
    if (state.string === "literal") {
      if (char === "'") state.string = null;
      index += 1;
      continue;
    }

    if (char === "#") break;
    if (line.startsWith('"""', index)) {
      state.string = "multiline-basic";
      index += 3;
      continue;
    }
    if (line.startsWith("'''", index)) {
      state.string = "multiline-literal";
      index += 3;
      continue;
    }
    if (char === '"') state.string = "basic";
    else if (char === "'") state.string = "literal";
    else if (char === "[") state.squareDepth += 1;
    else if (char === "]" && state.squareDepth > 0) state.squareDepth -= 1;
    else if (char === "{") state.curlyDepth += 1;
    else if (char === "}" && state.curlyDepth > 0) state.curlyDepth -= 1;
    index += 1;
  }

  // Valid TOML basic and literal strings cannot cross a physical newline.
  if (state.string === "basic" || state.string === "literal") state.string = null;
}

function scanToml(source) {
  const tables = [];
  const assignments = [];
  const state = { string: null, squareDepth: 0, curlyDepth: 0 };
  let currentTable = null;
  let activeAssignment = null;

  for (const line of linesWithOffsets(source)) {
    const structuralLine = neutralState(state);
    const header = structuralLine ? parseTableHeader(line.text) : null;
    if (header) {
      currentTable = {
        ...header,
        keyPath: keyPath(header.path)?.parts || [],
        start: line.start,
        bodyStart: line.end,
        end: source.length,
      };
      tables.push(currentTable);
      activeAssignment = null;
      continue;
    }

    if (structuralLine) {
      const parsedKey = keyPath(line.text, true);
      if (parsedKey) {
        activeAssignment = {
          key: parsedKey.parts.join("."),
          keyPath: parsedKey.parts,
          start: line.start,
          valueStart: line.start + parsedKey.valueOffset,
          end: line.end,
          table: currentTable,
        };
        assignments.push(activeAssignment);
      }
    }

    scanTomlLine(line.text, state);
    if (activeAssignment) {
      activeAssignment.end = line.end;
      if (neutralState(state)) activeAssignment = null;
    }
  }

  for (let index = 0; index < tables.length; index += 1) {
    tables[index].end = index + 1 < tables.length ? tables[index + 1].start : source.length;
  }
  return { assignments, tables };
}

function rootAssignments(scan, key) {
  return scan.assignments.filter(assignment =>
    assignment.table === null && assignment.keyPath.length === 1 && assignment.keyPath[0] === key);
}

function assignmentText(source, assignment) {
  return source.slice(assignment.start, assignment.end);
}

function assignmentStringValue(source, assignment) {
  const text = source.slice(assignment.valueStart, assignment.end).trim();
  const match = text.match(/^(?:"((?:\\.|[^"\\])*)"|'([^']*)')\s*(?:#.*)?$/s);
  if (!match) return null;
  if (match[2] !== undefined) return match[2];
  try {
    return JSON.parse(`"${match[1]}"`);
  } catch {
    return null;
  }
}

function assignmentBooleanValue(source, assignment) {
  const text = source.slice(assignment.valueStart, assignment.end).trim();
  const match = text.match(/^(true|false)\s*(?:#.*)?$/s);
  return match ? match[1] === "true" : null;
}

function providerName(table) {
  return !table.arrayTable && table.keyPath.length === 2 && table.keyPath[0] === "model_providers"
    ? table.keyPath[1] : null;
}

function imageMcpPath(parts) {
  return parts[0] === "mcp_servers" && parts[1] === MCP_SERVER_NAME;
}

function managedImageMcpRange(table, scan, source) {
  if (table.arrayTable || table.keyPath.length !== 2 || !imageMcpPath(table.keyPath)) return null;
  // The marker immediately follows our own header. A matching line inside a
  // user's multiline string is ordinary data and cannot establish ownership.
  const marker = source.slice(table.bodyStart, table.end).match(/^[^\n]*(?:\n|$)/)[0];
  if (marker.trim() !== IMAGE_MCP_MARKER) return null;
  // Keep the command that a user-supplied setting or child table depends on.
  const fields = scan.assignments.filter(assignment => assignment.table === table);
  if (fields.some(field => field.keyPath.length !== 1 || !IMAGE_MCP_FIELDS.has(field.key)) ||
      scan.tables.some(child => child.keyPath.length > 2 && imageMcpPath(child.keyPath))) return null;
  const lastFieldEnd = fields.length ? fields[fields.length - 1].end : table.bodyStart + marker.length;
  // Comments after the last owned field can introduce the next user's section.
  const blankLines = source.slice(lastFieldEnd, table.end).match(/^(?:[ \t]*\r?\n)*/)[0];
  return { start: table.start, end: lastFieldEnd + blankLines.length };
}

function imageMcpNameTaken(scan) {
  if (scan.tables.some(table => imageMcpPath(table.keyPath) ||
      table.arrayTable && table.keyPath.length === 1 && table.keyPath[0] === "mcp_servers")) return true;
  return scan.assignments.some(assignment => {
    const parts = [...(assignment.table?.keyPath || []), ...assignment.keyPath];
    // An inline mcp_servers map is closed to subsequent table definitions.
    return parts[0] === "mcp_servers" && (parts.length === 1 || parts[1] === MCP_SERVER_NAME);
  });
}

function isTokenXProviderName(name) {
  return name === "tokenx" || name === "copilot-bridge";
}

function isManagedProviderTable(table, scan, source, proxyPort) {
  const name = providerName(table);
  if (!name) return false;
  const field = key => {
    const assignment = scan.assignments.find(item => item.table === table && item.keyPath.length === 1 && item.keyPath[0] === key);
    return assignment ? assignmentStringValue(source, assignment) : null;
  };
  const value = field("base_url");
  if (!value) return false;
  const escapedPort = proxyPort === undefined ? "\\d+" : String(proxyPort).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!new RegExp(`^http://127\\.0\\.0\\.1:${escapedPort}/v1/?$`, "i").test(value)) return false;
  if (isTokenXProviderName(name)) return true;
  // Previous TokenX releases used a different provider identifier. Recognize
  // that same-product profile by its full configuration, never by guessing
  // another application's name or claiming every local model provider.
  const nativeAuth = scan.assignments.find(item => item.table === table &&
    item.keyPath.length === 1 && item.keyPath[0] === "requires_openai_auth");
  return field("name") === "TokenX" && field("wire_api") === "responses" &&
    (field("env_key") === "OPENAI_API_KEY" || field("experimental_bearer_token") === "PROXY_MANAGED" ||
      nativeAuth && assignmentBooleanValue(source, nativeAuth) === true &&
      field("env_key") === null && field("experimental_bearer_token") === null);
}

function managedProviderNames(scan, source, proxyPort) {
  return scan.tables.filter(table => isManagedProviderTable(table, scan, source, proxyPort)).map(providerName);
}

function managedDefaultComments(scan, source, proxyPort) {
  return new Set(["tokenx", ...managedProviderNames(scan, source, proxyPort)].map(name => `${name.toLowerCase()} default`));
}

function validCompatibilityProviderId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_][A-Za-z0-9_-]{0,79}$/.test(value) &&
    !RESERVED_PROVIDER_IDS.has(value.toLowerCase());
}

function hasProviderCollision(scan, source, proxyPort, id) {
  const owned = scan.tables.some(table => providerName(table) === id &&
    isManagedProviderTable(table, scan, source, proxyPort));
  for (const table of scan.tables) {
    if (table.keyPath[0] !== "model_providers" || table.keyPath[1] !== id) continue;
    if (!owned || table.arrayTable && table.keyPath.length === 2) return true;
  }
  for (const assignment of scan.assignments) {
    const enclosing = assignment.table?.keyPath || [];
    const fullPath = [...enclosing, ...assignment.keyPath];
    if (fullPath[0] !== "model_providers") continue;
    // An inline model_providers map is closed to new TOML table definitions.
    if (fullPath.length === 1) return true;
    if (fullPath[1] !== id) continue;
    if (!owned || enclosing.length < 2) return true;
  }
  return false;
}

function compatibilityProviderIds(scan, source, proxyPort, opts) {
  const ids = new Set();
  const add = id => {
    if (ids.size >= MAX_COMPATIBILITY_PROVIDERS || !validCompatibilityProviderId(id)) return;
    // A previous grant or backup cannot take over a provider the user has
    // since repointed elsewhere. TOML keys and selectors are case-sensitive.
    if (hasProviderCollision(scan, source, proxyPort, id)) return;
    ids.add(id);
  };
  managedProviderNames(scan, source, proxyPort).forEach(add);
  for (const previous of opts.compatibilitySources) {
    const { body } = withoutBom(previous);
    managedProviderNames(scanToml(body), body, proxyPort).forEach(add);
  }
  opts.compatibilityProviderIds.forEach(add);
  return ids;
}

function profileProviderReferences(scan, source) {
  const names = new Set();
  for (const assignment of scan.assignments) {
    const table = assignment.table;
    const fullPath = [...(table?.keyPath || []), ...assignment.keyPath];
    if (table?.arrayTable || fullPath.length !== 3 || fullPath[0] !== "profiles" || fullPath[2] !== "model_provider") continue;
    const value = assignmentStringValue(source, assignment);
    if (value) names.add(value);
  }
  return names;
}

function isManagedDefaultLine(source, assignment, value, comments) {
  const text = assignmentText(source, assignment).trim();
  const prefix = `${assignment.key} = ${value} # `;
  return text.startsWith(prefix) && comments.has(text.slice(prefix.length).toLowerCase());
}

function managedCatalogPaths(opts, scan, source, proxyPort) {
  const paths = new Set([opts.modelCatalogPath, ...opts.legacyModelCatalogPaths].filter(Boolean));
  // An owned old profile's namespace can locate its exact previous catalog,
  // while custom paths and files in unrelated directories remain untouched.
  const match = opts.modelCatalogPath.match(/^(.*[/\\])\.tokenx([/\\]codex-model-catalog\.json)$/i);
  if (match) for (const name of managedProviderNames(scan, source, proxyPort)) {
    if (/^[a-z0-9_-]+$/i.test(name)) paths.add(`${match[1]}.${name}${match[2]}`);
  }
  return paths;
}

function removeRanges(source, ranges) {
  const sorted = ranges
    .filter(range => range && range.end > range.start)
    .sort((left, right) => left.start - right.start || left.end - right.end);
  if (!sorted.length) return source;

  const merged = [];
  for (const range of sorted) {
    const previous = merged[merged.length - 1];
    if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end);
    else merged.push({ start: range.start, end: range.end });
  }

  let result = "";
  let cursor = 0;
  for (const range of merged) {
    result += source.slice(cursor, range.start);
    cursor = range.end;
  }
  return result + source.slice(cursor);
}

function hasTopLevelKey(scan, key) {
  return rootAssignments(scan, key).length > 0;
}

function tomlString(value) {
  // TOML basic strings and JSON strings share the escaping needed for Windows
  // paths, quotes, and control characters.
  return JSON.stringify(String(value));
}

function normalizeOptions(options = {}) {
  return {
    platform: options.platform || process.platform,
    imageMcp: options.imageMcp,
    chatgptAuth: options.chatgptAuth === true,
    modelCatalogPath: options.modelCatalogPath || "",
    legacyModelCatalogPaths: Array.isArray(options.legacyModelCatalogPaths)
      ? options.legacyModelCatalogPaths.filter(value => typeof value === "string" && value) : [],
    compatibilityProviderIds: Array.isArray(options.compatibilityProviderIds)
      ? options.compatibilityProviderIds.slice(0, 32) : [],
    compatibilitySources: Array.isArray(options.compatibilitySources)
      ? options.compatibilitySources.filter(value => typeof value === "string").slice(0, 8) : [],
    defaultContextWindow: Number.isFinite(options.defaultContextWindow)
      ? options.defaultContextWindow
      : DEFAULT_CONTEXT_WINDOW,
    defaultAutoCompactTokenLimit: Number.isFinite(options.defaultAutoCompactTokenLimit)
      ? options.defaultAutoCompactTokenLimit
      : DEFAULT_AUTO_COMPACT_TOKEN_LIMIT,
  };
}

function tokenxDefaultLine(key, value) {
  return `${key} = ${value} # ${TOKENX_DEFAULT_COMMENT}`;
}

function tokenxCatalogLine(modelCatalogPath) {
  return tokenxDefaultLine("model_catalog_json", tomlString(modelCatalogPath));
}

function imageMcpBlock(config, newline) {
  const args = Array.isArray(config.args) ? config.args : [];
  const timeout = (value, fallback) => Number.isInteger(value) && value > 0 ? value : fallback;
  return [
    `[mcp_servers.${MCP_SERVER_NAME}]`,
    IMAGE_MCP_MARKER,
    `command = ${tomlString(config.command)}`,
    `args = [${args.map(tomlString).join(", ")}]`,
    `startup_timeout_sec = ${timeout(config.startupTimeoutSec, 15)}`,
    `tool_timeout_sec = ${timeout(config.toolTimeoutSec, 660)}`,
  ].join(newline);
}

function endsWithLineBreak(value) {
  return /(?:\r\n|\n|\r)$/.test(value);
}

function endsWithBlankLine(value) {
  return /(?:\r\n|\n|\r)[ \t]*(?:\r\n|\n|\r)$/.test(value);
}

function injectCodexConfig(source, proxyPort, options = {}) {
  const opts = normalizeOptions(options);
  const { bom, body } = withoutBom(source);
  const newline = detectNewline(body);
  const scan = scanToml(body);
  const aliases = compatibilityProviderIds(scan, body, proxyPort, opts);
  const removalRanges = [];

  // TokenX must become the active provider while running, so replace any
  // existing top-level selection. The caller's backup remains the baseline
  // used by restoreCodexConfigContents.
  removalRanges.push(...rootAssignments(scan, "model_provider"));
  for (const assignment of rootAssignments(scan, "base_url")) {
    const value = assignmentStringValue(body, assignment);
    if (value && /127\.0\.0\.1/i.test(value)) removalRanges.push(assignment);
  }

  // Versions before the model catalog carried these as global defaults. That
  // made smaller models claim a 1M window too. Migrate only our exact marked
  // lines; an unmarked or edited user setting remains authoritative.
  const comments = managedDefaultComments(scan, body, proxyPort);
  const legacyDefaults = new Map([
    ["model_context_window", [opts.defaultContextWindow]],
    ["model_auto_compact_token_limit", [opts.defaultAutoCompactTokenLimit]],
    ["model_catalog_json", [...managedCatalogPaths(opts, scan, body, proxyPort)].map(tomlString)],
  ]);
  for (const assignment of scan.assignments) {
    if (assignment.table === null && (legacyDefaults.get(assignment.key) || [])
      .some(value => isManagedDefaultLine(body, assignment, value, comments))) {
      removalRanges.push(assignment);
    }
  }
  for (const table of scan.tables) {
    const name = providerName(table);
    if (name === "tokenx" || aliases.has(name) && isManagedProviderTable(table, scan, body, proxyPort)) removalRanges.push(table);
    removalRanges.push(managedImageMcpRange(table, scan, body));
  }

  const cleaned = removeRanges(body, removalRanges);
  const cleanScan = scanToml(cleaned);
  const firstTable = cleanScan.tables[0];
  const providerOffset = firstTable ? firstTable.start : cleaned.length;
  const prefix = cleaned.slice(0, providerOffset);
  const suffix = cleaned.slice(providerOffset);

  const injectedTop = [`model_provider = "tokenx"`];
  if (opts.modelCatalogPath && !hasTopLevelKey(cleanScan, "model_catalog_json")) {
    injectedTop.push(tokenxCatalogLine(opts.modelCatalogPath));
  }
  let result = `${injectedTop.join(newline)}${newline}${prefix}`;
  if (result && !endsWithLineBreak(result)) result += `${newline}${newline}`;
  else if (!endsWithBlankLine(result)) result += newline;

  const provider = name => [
    `[model_providers.${name}]`,
    `name = "TokenX"`,
    `base_url = "http://127.0.0.1:${proxyPort}/v1"`,
    // The bridge uses the same public placeholder on both platforms. Windows
    // desktop launchers may retain a pre-setx environment after Codex reopens,
    // so supply it directly for this loopback provider. It is not a real key.
    ...(opts.chatgptAuth
      ? [`requires_openai_auth = true`]
      : opts.platform === "win32"
        ? [`experimental_bearer_token = "PROXY_MANAGED"`, `requires_openai_auth = false`]
        : [`env_key = "OPENAI_API_KEY"`]),
    `wire_api = "responses"`,
  ].join(newline);
  result += ["tokenx", ...aliases].map(provider).join(`${newline}${newline}`);
  if (typeof opts.imageMcp?.command === "string" && opts.imageMcp.command.trim() && !imageMcpNameTaken(cleanScan)) {
    result += `${newline}${newline}${imageMcpBlock(opts.imageMcp, newline)}`;
  }
  result += suffix ? `${newline}${newline}${suffix}` : newline;
  return `${bom}${result}`;
}

function restoredProviderAssignment(backupBody, backupScan) {
  const assignment = rootAssignments(backupScan, "model_provider")[0];
  return assignment ? assignmentText(backupBody, assignment).trimEnd() : "";
}

// Restore only fields and sections demonstrably owned by TokenX. Everything
// else comes from the live file so settings added while TokenX is running are
// never rolled back to an old .bak snapshot.
function restoreCodexConfigContents(liveSource, backupSource = "", options = {}) {
  const opts = normalizeOptions(options);
  const live = withoutBom(liveSource);
  const newline = detectNewline(live.body || sourceText(backupSource));
  const liveScan = scanToml(live.body);

  // Old TokenX versions could accidentally snapshot their own injected config.
  // Such a backup is not a user baseline and must never resurrect the bridge.
  const usableBackup = isTokenXManagedConfig(backupSource) ? "" : sourceText(backupSource);
  const backup = withoutBom(usableBackup);
  const backupScan = scanToml(backup.body);
  const managedTables = liveScan.tables.filter(table =>
    isManagedProviderTable(table, liveScan, live.body));
  const managedNames = new Set(managedTables.map(providerName));
  const profileNames = profileProviderReferences(liveScan, live.body);
  const restorableNames = new Set(backupScan.tables
    .filter(table => isTokenXProviderName(providerName(table)))
    .map(providerName));
  // A preserved named profile must not point at a definition we remove. Keep
  // only the local definitions those profiles still need, unless an original
  // user-owned definition with that name will be restored from the baseline.
  const removalRanges = managedTables.filter(table =>
    !profileNames.has(providerName(table)) || restorableNames.has(providerName(table)));
  removalRanges.push(...liveScan.tables.map(table => managedImageMcpRange(table, liveScan, live.body)));

  // A non-TokenX selection may have been added while the bridge was running;
  // never delete it. Remove only a selection tied to a managed local section.
  for (const assignment of rootAssignments(liveScan, "model_provider")) {
    const value = assignmentStringValue(live.body, assignment);
    if (value && managedNames.has(value)) removalRanges.push(assignment);
  }

  const defaults = [
    ["model_context_window", opts.defaultContextWindow],
    ["model_auto_compact_token_limit", opts.defaultAutoCompactTokenLimit],
  ];
  defaults.push(...[...managedCatalogPaths(opts, liveScan, live.body)].map(value => ["model_catalog_json", tomlString(value)]));
  const comments = managedDefaultComments(liveScan, live.body);
  for (const [key, value] of defaults) {
    if (hasTopLevelKey(backupScan, key)) continue;
    for (const assignment of rootAssignments(liveScan, key)) {
      if (isManagedDefaultLine(live.body, assignment, value, comments)) removalRanges.push(assignment);
    }
  }

  let restored = removeRanges(live.body, removalRanges);
  let restoredScan = scanToml(restored);
  const backupProvider = restoredProviderAssignment(backup.body, backupScan);
  if (backupProvider && !hasTopLevelKey(restoredScan, "model_provider")) {
    restored = `${backupProvider}${newline}${restored}`;
    restoredScan = scanToml(restored);
  }

  // Injection replaces a same-named provider table. Restore a pre-existing,
  // non-local table from the backup once, but never duplicate it on restore.
  const existingNames = new Set(restoredScan.tables.map(providerName).filter(Boolean));
  const providerBlocks = backupScan.tables
    .filter(table => isTokenXProviderName(providerName(table)) && !existingNames.has(providerName(table)))
    .map(table => backup.body.slice(table.start, table.end).trimEnd());
  if (providerBlocks.length) {
    const tableOffset = restoredScan.tables[0] ? restoredScan.tables[0].start : restored.length;
    let prefix = restored.slice(0, tableOffset);
    const suffix = restored.slice(tableOffset);
    if (prefix && !endsWithLineBreak(prefix)) prefix += `${newline}${newline}`;
    else if (prefix && !endsWithBlankLine(prefix)) prefix += newline;
    restored = `${prefix}${providerBlocks.join(`${newline}${newline}`)}`;
    restored += suffix ? `${newline}${newline}${suffix}` : newline;
  }

  return `${live.bom}${restored}`;
}

function isTokenXManagedConfig(source, proxyPort) {
  const { body } = withoutBom(source);
  const scan = scanToml(body);
  if (scan.tables.some(table => managedImageMcpRange(table, scan, body))) return true;
  const selectedNames = new Set(
    rootAssignments(scan, "model_provider")
      .map(assignment => assignmentStringValue(body, assignment))
      .filter(Boolean)
  );
  if (!selectedNames.size) return false;
  return scan.tables.some(table =>
    selectedNames.has(providerName(table)) &&
      isManagedProviderTable(table, scan, body, proxyPort));
}

function isTokenXManagedAuth(source) {
  try {
    const auth = typeof source === "string" || Buffer.isBuffer(source)
      ? JSON.parse(String(source))
      : source;
    return !!auth && typeof auth === "object" &&
      auth.OPENAI_API_KEY === "PROXY_MANAGED";
  } catch {
    return false;
  }
}

// A non-secret legacy-mode override. Malformed preferences fail before native account
// authentication can accidentally be replaced with the placeholder API key.
function parseCodexNativeAuthPreference(source) {
  const value = JSON.parse(sourceText(source));
  if (!value || Array.isArray(value) || typeof value !== "object" || typeof value.enabled !== "boolean") {
    throw new Error("codex-native-auth.json must contain a boolean enabled field");
  }
  return value.enabled;
}

module.exports = {
  scanToml,
  assignmentStringValue,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_AUTO_COMPACT_TOKEN_LIMIT,
  injectCodexConfig,
  restoreCodexConfigContents,
  isTokenXManagedConfig,
  isTokenXManagedAuth,
  parseCodexNativeAuthPreference,
};
