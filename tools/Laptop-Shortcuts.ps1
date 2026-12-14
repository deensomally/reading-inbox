# Run in the laptop's own Windows account after local and remote pairing.
[CmdletBinding()]
param(
  [Parameter(Mandatory)]
  [ValidatePattern('^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*\.ts\.net$')]
  [string]$HomeHost,
  [string]$OutputDirectory = [Environment]::GetFolderPath("DesktopDirectory")
)
$ErrorActionPreference = 'Stop'
$desktop = $OutputDirectory
$urls = [ordered]@{
  'Local Reading Box'  = 'http://localhost:5173/#/subscriptions/inbox'
  'Remote Reading Box' = "https://$HomeHost/#/subscriptions/inbox"
}
foreach ($name in $urls.Keys) {
  $path = Join-Path $desktop "$name.url"
  if (Test-Path -LiteralPath $path) {
    Write-Warning "Keeping existing shortcut $path. Verify its address."
    continue
  }
  $body = "[InternetShortcut]`r`nURL=$($urls[$name])`r`n"
  New-Item -ItemType File -Path $path -Value $body | Out-Null
  Write-Host "Created $name on the desktop."
}
