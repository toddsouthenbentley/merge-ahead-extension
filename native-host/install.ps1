<#
.SYNOPSIS
Installs an optional helper that gives Merge Ahead your `gh auth token`, so you don't have to paste it.

.DESCRIPTION
The Windows version of install.sh. Run it from the repo folder in PowerShell:

  powershell -ExecutionPolicy Bypass -File native-host\install.ps1                  # for the extension loaded from src\
  powershell -ExecutionPolicy Bypass -File native-host\install.ps1 <extension-id>   # for a different extension ID
  powershell -ExecutionPolicy Bypass -File native-host\install.ps1 -Uninstall

Run it again if you move the repo: Chrome derives an unpacked extension's ID from its folder's path.
#>
param(
  [string]$ExtensionId,
  [switch]$Uninstall
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$hostName = 'merge_ahead.gh_token'
# On Windows, Chrome finds the manifest through this key's default value.
$registryKey = "Software\Google\Chrome\NativeMessagingHosts\$hostName"
$helperDir = Join-Path $env:LOCALAPPDATA 'Merge Ahead'
$helper = Join-Path $helperDir 'gh-token.bat'
$manifest = Join-Path $helperDir "$hostName.json"

if ($Uninstall) {
  [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($registryKey, $false)
  Remove-Item -LiteralPath $helperDir -Recurse -Force -ErrorAction SilentlyContinue
  Write-Host 'Removed the Merge Ahead token helper.'
  exit 0
}

# The path with each folder name's case as stored on disk and an upper-case drive letter, as Chrome has it
# when the folder is picked in "Load unpacked". The ID depends on the exact path, case included.
function Get-ExactPath([string]$Path) {
  $dir = Get-Item -LiteralPath $Path
  $names = New-Object System.Collections.Generic.List[string]
  while ($dir.Parent) {
    $name = $dir.Name
    $onDisk = Get-ChildItem -LiteralPath $dir.Parent.FullName -Directory -Force | Where-Object { $_.Name -eq $name }
    $names.Insert(0, $onDisk.Name)
    $dir = $dir.Parent
  }
  $root = $dir.FullName
  if ($root -match '^[a-z]:') {
    $root = $root.Substring(0, 1).ToUpperInvariant() + $root.Substring(1)
  }
  return $root + ($names -join '\')
}

if ($ExtensionId) {
  $id = $ExtensionId
} else {
  $src = Get-ExactPath (Join-Path $PSScriptRoot '..\src')
  # Chrome's ID for an unpacked extension: the first 16 bytes of the SHA-256 of its path (UTF-16 on Windows),
  # with each hex digit 0-f mapped to a-p.
  $hash = [Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::Unicode.GetBytes($src))
  $id = -join ($hash[0..15] | ForEach-Object { [char](97 + ($_ -shr 4)); [char](97 + ($_ -band 15)) })
}
if ($id -cnotmatch '^[a-p]{32}$') {
  throw "Not an extension ID: $id"
}

# Chrome may not start the helper with the PATH your terminal has, so it gets gh's full path.
$ghCommand = Get-Command gh -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $ghCommand) {
  throw "gh isn't installed: https://cli.github.com"
}
$gh = $ghCommand.Source

# Replies to any message with {"token": ...} from `gh auth token`, or {"error": ...}.
# A message is its length as 4 bytes in native byte order (little-endian on Windows), then JSON.
$helperScript = @'
$token = "$(& 'GH_PATH' auth token 2>$null)".Trim()
if ($LASTEXITCODE -eq 0 -and $token -match '^[A-Za-z0-9_]+$') {
  $json = '{"token":"' + $token + '"}'
} else {
  $json = '{"error":"gh auth token failed. Run gh auth login."}'
}
$bytes = [Text.Encoding]::UTF8.GetBytes($json)
$stdout = [Console]::OpenStandardOutput()
$stdout.Write([BitConverter]::GetBytes($bytes.Length), 0, 4)
$stdout.Write($bytes, 0, $bytes.Length)
$stdout.Flush()
'@.Replace('GH_PATH', $gh.Replace("'", "''"))

# Chrome can only start an .exe, .bat or .cmd. The PowerShell is passed encoded rather than as a script file,
# because execution policies (which some organisations enforce) block script files but not commands.
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($helperScript))
$bat = @(
  '@echo off',
  'rem Chrome native messaging host for Merge Ahead, written by native-host\install.ps1, which has the source.',
  "powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand $encoded",
  ''
) -join "`r`n"

$manifestJson = [ordered]@{
  name = $hostName
  description = 'Gives Merge Ahead your GitHub CLI token'
  path = $helper
  type = 'stdio'
  allowed_origins = @("chrome-extension://$id/")
} | ConvertTo-Json

New-Item -ItemType Directory -Path $helperDir -Force | Out-Null
[IO.File]::WriteAllText($helper, $bat, [Text.Encoding]::ASCII)
# Without an encoding, WriteAllText writes UTF-8 without a byte order mark; Windows PowerShell's Set-Content adds one.
[IO.File]::WriteAllText($manifest, $manifestJson)
# CreateSubKey also creates any missing parent keys.
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($registryKey)
$key.SetValue('', $manifest)
$key.Close()

Write-Host "Installed the Merge Ahead token helper for extension $id."
Write-Host "Check that the ID matches Merge Ahead's card in chrome://extensions, then reload the extension."
