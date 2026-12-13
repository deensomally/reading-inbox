# Run only after the backup, dependency installation and identity checks.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateSet('home','laptop')][string]$Role,
  [Parameter(Mandatory)]
  [ValidatePattern('^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*\.ts\.net$')]
  [string]$HomeHost,
  [string]$Login
)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
Remove-Item Env:OPENAI_API_KEY, Env:GEMINI_API_KEY, Env:READING_BOX_HOME_HOST, Env:READING_BOX_TAILNET_HOST, Env:READING_BOX_TAILNET_LOGIN -ErrorAction SilentlyContinue
$env:READING_BOX_HYBRID = $Role.ToLowerInvariant()
$env:READING_BOX_READER_PORT = '5173'
$env:READING_BOX_AI_CAP_CENTS = '25'
if ($Role -eq 'home') {
  if (-not $Login) { throw 'Supply the owner Tailscale login on home.' }
  $env:READING_BOX_TAILNET_HOST = $HomeHost.ToLowerInvariant()
  $env:READING_BOX_TAILNET_LOGIN = $Login
  $dir = $env:READING_BOX_DATA_DIR
  if (-not $dir) { $dir = Join-Path $env:LOCALAPPDATA 'Reading Box\feeds' }
  if (-not (Test-Path -LiteralPath (Join-Path $dir 'feeds.sqlite') -PathType Leaf)) {
    throw 'Expected the original home database. Check the directory before starting.'
  }
} else {
  $env:READING_BOX_HOME_HOST = $HomeHost.ToLowerInvariant()
}
npm.cmd run reading-box:qwen
if ($LASTEXITCODE -ne 0) { throw 'Check the reader startup messages.' }
