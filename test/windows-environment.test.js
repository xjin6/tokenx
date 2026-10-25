const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const {
  createWindowsEnvironment, planEnvironmentChanges, powershellExecutable, READ_SCRIPT, WRITE_SCRIPT,
} = require("../src/windows-environment");

const absent = () => ({ exists: false });
const entry = (value, kind = "String") => ({ exists: true, value, kind });
function baseline(user = {}, machine = {}) {
  return Object.fromEntries(["OPENAI_API_KEY", "OPENAI_BASE_URL", "NO_PROXY"]
    .map(name => [name, { user: user[name] || absent(), machine: machine[name] || absent() }]));
}

test("Windows environment changes preserve existing credentials, custom endpoints and proxy bypasses", () => {
  const values = baseline({
    OPENAI_API_KEY: entry("test-user-key"),
    OPENAI_BASE_URL: entry("https://fixture.invalid/v1"),
    NO_PROXY: entry("internal.example,%USERDOMAIN%", "ExpandString"),
  });
  const changes = planEnvironmentChanges(values, 18921);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].name, "NO_PROXY");
  assert.equal(changes[0].next.value, "internal.example,%USERDOMAIN%,127.0.0.1,localhost");
  assert.equal(changes[0].next.kind, "ExpandString");
  assert.deepEqual(changes[0].original, values.NO_PROXY.user);
  assert.ok(!JSON.stringify(changes).includes("test-user-key"));
});

test("Windows machine credentials and proxy exceptions survive user-level setup", () => {
  const values = baseline({}, {
    OPENAI_API_KEY: entry("test-machine-key"),
    OPENAI_BASE_URL: entry("https://fixture.invalid/v1"),
    NO_PROXY: entry("machine.internal,localhost"),
  });
  const changes = planEnvironmentChanges(values, 18921);
  assert.deepEqual(changes.map(change => change.name), ["NO_PROXY"]);
  assert.equal(changes[0].next.value, "machine.internal,localhost,127.0.0.1");
  assert.deepEqual(changes[0].original, absent());
  const wildcard = baseline({ NO_PROXY: entry("*") });
  assert.ok(!planEnvironmentChanges(wildcard, 18921).some(change => change.name === "NO_PROXY"));
});

test("Windows managed sentinels left by an interrupted run are eligible for cleanup", () => {
  const values = baseline({ OPENAI_API_KEY: entry("PROXY_MANAGED"), OPENAI_BASE_URL: entry("http://127.0.0.1:18921/v1") });
  const changes = planEnvironmentChanges(values, 18921);
  for (const name of ["OPENAI_API_KEY", "OPENAI_BASE_URL"]) {
    assert.deepEqual(changes.find(change => change.name === name).original, absent());
  }
});

test("direct Windows provider mode never writes or removes OpenAI environment settings", () => {
  for (const values of [baseline(), baseline({ OPENAI_API_KEY: entry('PROXY_MANAGED') }), baseline({ OPENAI_API_KEY: entry('test-user-key') })]) {
    const changes = planEnvironmentChanges(values, 18921, { manageCredentials: false });
    assert.deepEqual(changes.map(change => change.name), ['NO_PROXY']);
    assert.equal(changes[0].useSetx, undefined);
  }
});

test("Windows uses TokenX's setx values while keeping proxy exceptions out of setx's length limit", () => {
  const values = baseline({ NO_PROXY: entry('internal.example,'.repeat(100)) });
  const changes = planEnvironmentChanges(values, 18921);
  for (const [name, expected] of [['OPENAI_API_KEY', 'PROXY_MANAGED'], ['OPENAI_BASE_URL', 'http://127.0.0.1:18921/v1']]) {
    const change = changes.find(change => change.name === name);
    assert.equal(change.useSetx, true);
    assert.equal(change.next.value, expected);
    assert.equal(change.next.kind, 'String');
  }
  const bypass = changes.find(change => change.name === 'NO_PROXY');
  assert.equal(bypass.useSetx, undefined);
  assert.ok(bypass.next.value.length > 1024);
  assert.ok(bypass.next.value.startsWith(values.NO_PROXY.user.value));
});

test("Windows environment restores only accepted writes, preserves later edits and is idempotent", () => {
  const values = baseline({ NO_PROXY: entry("original.internal") });
  const writes = [];
  let reads = 0;
  const manager = createWindowsEnvironment({
    proxyPort: 18921,
    execute(command, args, settings) {
      assert.equal(command, powershellExecutable());
      assert.equal(settings.windowsHide, true);
      assert.equal(args[3], "Hidden");
      const script = Buffer.from(args[5], "base64").toString("utf16le");
      if (script === READ_SCRIPT) { reads++; return JSON.stringify(values); }
      assert.equal(script, WRITE_SCRIPT);
      const changes = JSON.parse(settings.input);
      writes.push(changes);
      const accepted = [];
      for (const [index, change] of changes.entries()) {
        if (JSON.stringify(values[change.name].user) !== JSON.stringify(change.expected)) continue;
        values[change.name].user = change.next;
        accepted.push(index);
      }
      return JSON.stringify(accepted);
    },
  });
  manager.restore();
  assert.equal(reads, 0);
  manager.enable();
  manager.enable();
  assert.equal(reads, 1);
  assert.equal(writes.length, 1);
  assert.equal(values.OPENAI_API_KEY.user.value, "PROXY_MANAGED");
  values.OPENAI_BASE_URL.user = entry("https://changed-by-user.invalid/v1");
  manager.restore();
  manager.restore();
  assert.equal(writes.length, 2);
  assert.ok(writes[0].filter(change => change.name.startsWith('OPENAI_')).every(change => change.useSetx));
  assert.ok(writes[1].every(change => !change.useSetx), 'restoration never exposes original user values to setx arguments');
  assert.deepEqual(values.OPENAI_API_KEY.user, absent());
  assert.equal(values.OPENAI_BASE_URL.user.value, "https://changed-by-user.invalid/v1");
  assert.equal(values.NO_PROXY.user.value, "original.internal");
});

test("Windows PowerShell environment scripts parse without accessing live settings", {
  skip: process.platform !== "win32",
}, () => {
  const parser = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$scripts = [Console]::In.ReadToEnd() | ConvertFrom-Json
foreach ($source in $scripts) {
  $tokens = $null; $errors = $null
  [void][System.Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$errors)
  if ($errors.Count) { throw (($errors | ForEach-Object { $_.Message }) -join '; ') }
}
Write-Output 'ok'
`;
  const result = execFileSync(powershellExecutable(), [
    "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand",
    Buffer.from(parser, "utf16le").toString("base64"),
  ], { input: JSON.stringify([READ_SCRIPT, WRITE_SCRIPT]), encoding: "utf8", windowsHide: true, timeout: 15000, stdio: ["pipe", "pipe", "pipe"] });
  assert.equal(result.trim(), "ok");
});

test("Windows PowerShell preserves empty and single-element write ledgers using an in-memory registry", {
  skip: process.platform !== "win32",
}, () => {
  // Only the registry transport and the OS broadcast are replaced. Execute the
  // production comparison, update and JSON code without opening any registry key.
  let isolated = WRITE_SCRIPT.replace(
    "[Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')",
    "$fixtureKey",
  );
  // Simulate only the OS setter. Production argument validation, verification,
  // rollback and restoration bookkeeping still execute in real PowerShell.
  const setxCall = '& $setx $change.name ([string]$change.next.value) | Out-Null';
  assert.ok(isolated.includes(setxCall));
  isolated = isolated.replace(setxCall, "$fixtureKey.SetValue($change.name, [string]$change.next.value, [Microsoft.Win32.RegistryValueKind]::String); $global:LASTEXITCODE = 0");
  const broadcastStart = isolated.indexOf("if ($applied.Count -gt 0) {");
  const outputStart = isolated.indexOf("ConvertTo-Json -InputObject @($applied.ToArray())", broadcastStart);
  assert.ok(broadcastStart >= 0 && outputStart > broadcastStart);
  isolated = isolated.slice(0, broadcastStart) + isolated.slice(outputStart);
  assert.doesNotMatch(isolated, /\[Microsoft\.Win32\.Registry\]::|SendMessageTimeout|& \$setx/);
  const fixture = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using Microsoft.Win32;
public sealed class TokenXFixtureKey : IDisposable {
  private readonly Dictionary<string, Tuple<object, RegistryValueKind>> values = new Dictionary<string, Tuple<object, RegistryValueKind>>(StringComparer.OrdinalIgnoreCase);
  public string[] GetValueNames() { var names = new string[values.Count]; values.Keys.CopyTo(names, 0); return names; }
  public object GetValue(string name, object fallback, RegistryValueOptions options) { return values.ContainsKey(name) ? values[name].Item1 : fallback; }
  public RegistryValueKind GetValueKind(string name) { return values[name].Item2; }
  public void SetValue(string name, object value, RegistryValueKind kind) { values[name] = Tuple.Create(value, kind); }
  public void DeleteValue(string name, bool throwMissing) { values.Remove(name); }
  public void Dispose() {}
}
'@
$fixtureKey = New-Object TokenXFixtureKey
`;
  for (const changes of [[], [{
    name: "NO_PROXY", expected: absent(), next: entry("fixture.internal,127.0.0.1,localhost"),
  }], [{ name: 'OPENAI_API_KEY', expected: absent(), next: entry('PROXY_MANAGED'), useSetx: true }]]) {
    const verify = changes.length
      ? `\nif ($fixtureKey.GetValue('${changes[0].name}', '', 0) -cne '${changes[0].next.value}') { throw 'fixture value was not written' }\n`
      : "\nif ($fixtureKey.GetValueNames().Length -ne 0) { throw 'empty write changed the fixture' }\n";
    const result = execFileSync(powershellExecutable(), [
      "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand",
      Buffer.from(fixture + isolated + verify, "utf16le").toString("base64"),
    ], { input: JSON.stringify(changes), encoding: "utf8", windowsHide: true, timeout: 15000, stdio: ["pipe", "pipe", "pipe"] });
    assert.deepEqual(JSON.parse(result), changes.length ? [0] : []);
  }
});
