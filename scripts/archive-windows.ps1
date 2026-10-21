param(
    [Parameter(Mandatory = $true)][string]$SourceDirectory,
    [Parameter(Mandatory = $true)][string]$DestinationPath
)

$ErrorActionPreference = 'Stop'
$source = (Resolve-Path -LiteralPath $SourceDirectory).Path
$children = @(Get-ChildItem -LiteralPath $source -Force)
if ($children.Count -ne 1 -or $children[0].PSIsContainer -or
    $children[0].Name -ine 'tokenx.exe' -or
    (($children[0].Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)) {
    throw 'Windows release directory must contain only tokenx.exe.'
}

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$destination = [System.IO.Path]::GetFullPath($DestinationPath)
# Create, never update: a stale sidecar or directory must not survive in the ZIP.
$archive = [System.IO.Compression.ZipFile]::Open($destination, [System.IO.Compression.ZipArchiveMode]::Create)
try {
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
        $archive, $children[0].FullName, 'TokenX.exe', [System.IO.Compression.CompressionLevel]::Optimal
    ) | Out-Null
} finally {
    $archive.Dispose()
}

# Preserve the existing ZIP's root filename and verify the actual archived bytes.
$archive = [System.IO.Compression.ZipFile]::OpenRead($destination)
try {
    if ($archive.Entries.Count -ne 1 -or $archive.Entries[0].FullName -cne 'TokenX.exe') {
        throw 'Windows ZIP must contain exactly one root TokenX.exe.'
    }
    $sourceStream = [System.IO.File]::OpenRead($children[0].FullName)
    $stream = $archive.Entries[0].Open()
    $hash = [System.Security.Cryptography.SHA256]::Create()
    try {
        $expectedHash = [BitConverter]::ToString($hash.ComputeHash($sourceStream)).Replace('-', '')
        $actualHash = [BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-', '')
        if ($actualHash -ne $expectedHash) { throw 'Archive verification failed: TokenX.exe' }
    } finally {
        $hash.Dispose()
        $stream.Dispose()
        $sourceStream.Dispose()
    }
} finally {
    $archive.Dispose()
}
Write-Output 'Verified Windows ZIP: one root TokenX.exe with matching SHA-256.'
