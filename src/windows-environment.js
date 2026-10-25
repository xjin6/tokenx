const path = require("node:path");
const { execFileSync } = require("node:child_process");

function powershellExecutable(env = process.env) {
  return path.join(env.SystemRoot || env.WINDIR || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

const SCRIPT_HEADER = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
function Read-Value($key, $name) {
  if ($null -eq $key -or $key.GetValueNames() -notcontains $name) {
    return @{ exists = $false }
  }
  return @{
    exists = $true
    value = [string]$key.GetValue($name, '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    kind = [string]$key.GetValueKind($name)
  }
}
`;

const READ_SCRIPT = SCRIPT_HEADER + `
$userKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
$machineKey = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment')
try {
  $values = @{}
  foreach ($name in @('OPENAI_API_KEY', 'OPENAI_BASE_URL', 'NO_PROXY')) {
    $values[$name] = @{ user = (Read-Value $userKey $name); machine = (Read-Value $machineKey $name) }
  }
  ConvertTo-Json -InputObject $values -Depth 5 -Compress
} finally {
  if ($null -ne $userKey) { $userKey.Dispose() }
  if ($null -ne $machineKey) { $machineKey.Dispose() }
}
`;

const WRITE_SCRIPT = SCRIPT_HEADER + `
$changes = @([Console]::In.ReadToEnd() | ConvertFrom-Json)
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
$applied = New-Object System.Collections.ArrayList
try {
  for ($index = 0; $index -lt $changes.Count; $index++) {
    $change = $changes[$index]
    $current = Read-Value $key $change.name
    $same = $current.exists -eq $change.expected.exists
    if ($same -and $current.exists) {
      $same = $current.value -ceq $change.expected.value -and $current.kind -eq $change.expected.kind
    }
    if (-not $same) { continue }
    if ($change.useSetx) {
      # Match TokenX's Windows environment injection. These two values are
      # public bridge settings, never a real API credential or user-owned value.
      if (($change.name -eq 'OPENAI_API_KEY' -and $change.next.value -eq 'PROXY_MANAGED') -or
          ($change.name -eq 'OPENAI_BASE_URL' -and $change.next.value -match '^http://127[.]0[.]0[.]1:[0-9]+/v1$')) {
        $setx = Join-Path $env:SystemRoot 'System32\\setx.exe'
        & $setx $change.name ([string]$change.next.value) | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Windows environment setup failed.' }
        # Record immediately so verification failure also rolls this write back.
        [void]$applied.Add($index)
        $saved = Read-Value $key $change.name
        if (-not $saved.exists -or $saved.value -cne $change.next.value -or $saved.kind -ne 'String') {
          throw 'Windows environment verification failed.'
        }
        continue
      } else { throw 'Unexpected bridge environment value.' }
    } elseif ($change.next.exists) {
      $kind = [Microsoft.Win32.RegistryValueKind]([Enum]::Parse([Microsoft.Win32.RegistryValueKind], $change.next.kind))
      $key.SetValue($change.name, [string]$change.next.value, $kind)
    } else {
      $key.DeleteValue($change.name, $false)
    }
    [void]$applied.Add($index)
  }
} catch {
  # Undo an incomplete batch before the caller loses the restoration ledger.
  # Neither existing API keys nor their values are written by this helper.
  for ($index = $applied.Count - 1; $index -ge 0; $index--) {
    $change = $changes[$applied[$index]]
    try {
      if ($change.expected.exists) {
        $kind = [Microsoft.Win32.RegistryValueKind]([Enum]::Parse([Microsoft.Win32.RegistryValueKind], $change.expected.kind))
        $key.SetValue($change.name, [string]$change.expected.value, $kind)
      } else {
        $key.DeleteValue($change.name, $false)
      }
    } catch {}
  }
  throw
} finally {
  $key.Dispose()
}
if ($applied.Count -gt 0) {
  try {
    Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class TokenXEnvironment { [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint msg, UIntPtr wParam, string lParam, uint flags, uint timeout, out UIntPtr result); }'
    $result = [UIntPtr]::Zero
    [void][TokenXEnvironment]::SendMessageTimeout([IntPtr]0xffff, 0x1a, [UIntPtr]::Zero, 'Environment', 2, 1000, [ref]$result)
  } catch {}
}
ConvertTo-Json -InputObject @($applied.ToArray()) -Compress
`;

function runPowerShell(script, input, execute = execFileSync) {
  return execute(powershellExecutable(), [
    "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand",
    Buffer.from(script, "utf16le").toString("base64"),
  ], { input, encoding: "utf8", windowsHide: true, timeout: 15000, maxBuffer: 262144, stdio: ["pipe", "pipe", "pipe"] });
}

function planEnvironmentChanges(values, proxyPort, { manageCredentials = true } = {}) {
  const changes = [];
  for (const [name, value] of [
    ["OPENAI_API_KEY", "PROXY_MANAGED"],
    ["OPENAI_BASE_URL", `http://127.0.0.1:${proxyPort}/v1`],
  ]) {
    if (!manageCredentials) continue;
    const current = values[name].user;
    const effective = current.exists ? current : values[name].machine;
    // The local bridge accepts any bearer value. Keep an existing API key and
    // base URL intact, including machine settings inherited by new apps.
    if (effective.exists && effective.value && effective.value !== value) continue;
    if (!current.exists && effective.exists && effective.value === value) continue;
    changes.push({
      name, expected: current,
      next: { exists: true, value, kind: "String" },
      useSetx: true,
      // Recognize our sentinels after an interrupted previous process, too.
      original: current.exists && current.value === value ? { exists: false } : current,
    });
  }
  const current = values.NO_PROXY.user;
  const effective = current.exists ? current : values.NO_PROXY.machine;
  const previous = effective.exists ? effective.value : "";
  const entries = new Set(previous.split(",").map(value => value.trim().toLowerCase()));
  const missing = ["127.0.0.1", "localhost"].filter(value => !entries.has(value) && !entries.has("*"));
  if (missing.length) {
    changes.push({
      name: "NO_PROXY", expected: current, original: current,
      next: {
        exists: true,
        value: previous + (previous && !previous.endsWith(",") ? "," : "") + missing.join(","),
        kind: effective.exists ? effective.kind : "String",
      },
    });
  }
  return changes;
}

function createWindowsEnvironment({ proxyPort, execute = execFileSync, manageCredentials = true } = {}) {
  let owned = null;
  function write(changes) {
    if (!changes.length) return [];
    return JSON.parse(runPowerShell(WRITE_SCRIPT, JSON.stringify(changes), execute));
  }
  return {
    enable() {
      if (owned !== null) return;
      const values = JSON.parse(runPowerShell(READ_SCRIPT, undefined, execute));
      const changes = planEnvironmentChanges(values, proxyPort, { manageCredentials });
      owned = write(changes).map(index => changes[index]);
    },
    restore() {
      if (owned === null) return;
      // Restore only values we changed that still equal our own injected value.
      // A user's edits while TokenX runs must survive pause, disconnect and quit.
      write(owned.map(change => ({ name: change.name, expected: change.next, next: change.original })));
      owned = null;
    },
  };
}

module.exports = { createWindowsEnvironment, planEnvironmentChanges, powershellExecutable, READ_SCRIPT, WRITE_SCRIPT };
