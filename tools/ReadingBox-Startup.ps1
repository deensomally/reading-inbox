# Per-user sign-in and maintenance for an already deployed hybrid reader.
# No elevation, password, firewall, Serve reset, sleep or power changes.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateSet('Install','Logon','Start','Open','Stop','Pause','Resume','Status','Remove','Memory','MeasureNextLogon')][string]$Action,
  [ValidateSet('home','laptop')][string]$Role,
  [string]$HomeHost,
  [string]$Login,
  [string]$DataDirectory = $env:READING_BOX_DATA_DIR,
  [string]$ReaderProfile = $env:READING_BOX_PROFILE,
  [int]$CollectorPort = $env:READING_BOX_PORT,
  [string]$HomeShortcut,
  [string]$Browser,
  [ValidatePattern('^[a-zA-Z0-9 _.-]+$')][string]$BrowserProfile,
  [string]$StateDirectory = (Join-Path $env:LOCALAPPDATA 'Reading Box\startup-1'),
  [string]$StartupFolder = [Environment]::GetFolderPath('Startup')
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$scriptFile = $PSCommandPath
$runner = Join-Path $PSScriptRoot 'startup.ts'
$state = [IO.Path]::GetFullPath($StateDirectory)
$manifest = Join-Path $state 'links.json'
$config = Join-Path $state 'startup.json'
$status = Join-Path $state 'status.json'
$pause = Join-Path $state 'paused'
$stopped = Join-Path $state 'stopped'
$fault = Join-Path $state 'faulted'
$original = Join-Path $state 'original.lnk'
$measureOnce = Join-Path $state 'measure-once'
$measurement = Join-Path $state 'last-memory.json'
$utf8 = New-Object System.Text.UTF8Encoding($false)
function Write-ReadingBoxFile([string]$Path, [string]$Text) {
  [IO.File]::WriteAllText($Path,$Text,$utf8)
}
function Read-ReadingBoxFile([string]$Path) {
  # Let the supervisor atomically replace status while a reader has the
  # previous snapshot open on Windows.
  $share = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
  $stream = [IO.File]::Open($Path,[IO.FileMode]::Open,[IO.FileAccess]::Read,$share)
  try {
    $reader = New-Object IO.StreamReader($stream,$utf8)
    try { return ($reader.ReadToEnd() | ConvertFrom-Json) }
    finally { $reader.Dispose() }
  } finally { $stream.Dispose() }
}
function Get-ReadingBoxShell {
  # Keep the existing Desktop route. Never discover an alternate host via PATH
  # or switch shells after a failed policy check.
  if ($PSVersionTable.PSEdition -eq 'Desktop') {
    return (Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\powershell.exe')
  }
  $version = $PSVersionTable.PSVersion
  if (!$IsWindows -or $version.Major -ne 7 -or $version.PreReleaseLabel) {
    throw 'Use stable Microsoft PowerShell 7 on Windows.'
  }
  $expected = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'PowerShell\7\pwsh.exe'
  $exe = [Diagnostics.Process]::GetCurrentProcess().MainModule.FileName
  if ($exe -ne $expected -or (Join-Path $PSHOME 'pwsh.exe') -ne $expected) {
    throw 'Use the system PowerShell 7 installation in Program Files.'
  }
  $sig = Microsoft.PowerShell.Security\Get-AuthenticodeSignature -LiteralPath $exe -ErrorAction Stop
  if ($sig.Status -ne 'Valid' -or !$sig.SignerCertificate -or
      $sig.SignerCertificate.GetNameInfo('SimpleName', $false) -ne 'Microsoft Corporation') {
    throw 'Cannot verify the Microsoft signature on PowerShell 7.'
  }
  if ((Microsoft.PowerShell.Security\Get-ExecutionPolicy -Scope Process) -ne 'Undefined') {
    throw 'Run PowerShell 7 under the normal account policy without a process override.'
  }
  return $exe
}
function Set-ReadingBoxLink([string]$Path, [string]$Mode, [string]$Shell) {
  $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($Path)
  $shortcut.TargetPath = $Shell
  $shortcut.WorkingDirectory = $root
  $shortcut.Arguments = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -File "' + $scriptFile + '" -Action ' + $Mode + ' -StateDirectory "' + $state + '"'
  $shortcut.WindowStyle = 7
  $shortcut.Description = 'Reading Box private reader'
  $shortcut.Save()
}
function Test-ReadingBoxIdle([switch]$Stopping) {
  & $node --experimental-strip-types --experimental-sqlite $runner idle $state
  if ($LASTEXITCODE -eq 0) { return $true }
  if ($LASTEXITCODE -eq 3) { return $false }
  if ($LASTEXITCODE -eq 4) {
    if ($Stopping) { return $false }
    throw 'A collector is still closing or was started separately. Verify it has stopped before maintenance.'
  }
  throw 'Cannot check supervisor ownership.'
}
function Wait-ReadingBoxIdle {
  $until = [DateTime]::UtcNow.AddSeconds(65)
  do {
    if (Test-ReadingBoxIdle -Stopping) { return }
    Start-Sleep -Milliseconds 350
  } while ([DateTime]::UtcNow -lt $until)
  throw 'A supervisor is still stopping. Check Status before maintenance.'
}

# Count resident private pages once. Include a separate model runner only
# when its parent is Ollama. Never start the CLI to inspect an idle machine.
function Get-ReadingBoxMemory {
  param([object[]]$Rows = @(Get-CimInstance -ClassName Win32_PerfFormattedData_PerfProc_Process -Filter "Name LIKE 'ollama%' OR Name LIKE 'tailscale%' OR Name LIKE 'llama-server%'" -OperationTimeoutSec 5))
  $parents = @($rows | Where-Object Name -Match '^ollama( app)?(#\d+)?$' | ForEach-Object { $_.IDProcess })
  $ollamaBytes = 0L
  $tailscaleBytes = 0L
  foreach ($row in $rows) {
    if ($null -eq $row.WorkingSetPrivate) { throw 'Private working set unavailable.' }
    if ($row.Name -match '^ollama( app|_llama_server)?(#\d+)?$' -or
        ($row.Name -match '^llama-server(#\d+)?$' -and $parents -contains $row.CreatingProcessID)) {
      $ollamaBytes += $row.WorkingSetPrivate
    } elseif ($row.Name -match '^tailscale(d|-ipn)?(#\d+)?$') {
      $tailscaleBytes += $row.WorkingSetPrivate
    }
  }
  [pscustomobject]@{
    OllamaMiB = [math]::Round($ollamaBytes / 1MB, 2)
    TailscaleMiB = [math]::Round($tailscaleBytes / 1MB, 2)
    CombinedMiB = [math]::Round(($ollamaBytes + $tailscaleBytes) / 1MB, 2)
  }
}

function Measure-ReadingBoxSignIn {
  # Opt-in, single run in this sign-in process after the supervisor starts.
  # Keep only aggregate peaks, not process names, identities or model data.
  Remove-Item -LiteralPath $measureOnce
  $peak = [ordered]@{ StartedUtc=[DateTime]::UtcNow.ToString('o'); Samples=0; OllamaMiB=0; TailscaleMiB=0; CombinedMiB=0 }
  $clock = [Diagnostics.Stopwatch]::StartNew()
  do {
    $sample = Get-ReadingBoxMemory
    $peak.Samples++
    foreach ($field in @('OllamaMiB','TailscaleMiB','CombinedMiB')) {
      if ($sample.$field -gt $peak[$field]) { $peak[$field] = $sample.$field }
    }
    Start-Sleep -Seconds 2
  } while ($clock.Elapsed.TotalSeconds -lt 60)
  # The combined peak comes from a single sample. The individual peaks
  # may have occurred at different times.
  Write-ReadingBoxFile $measurement ($peak | ConvertTo-Json -Compress)
}

# Remove keys only in the dedicated launcher process. A caller's settings
# outside this process and the machine environment are never changed.
$hiddenNames = @('NODE_OPTIONS','NODE_PATH','OPENAI_API_KEY','GOOGLE_API_KEY','GEMINI_API_KEY')
$oldValues = @{}
foreach ($name in $hiddenNames) {
  $oldValues[$name] = [Environment]::GetEnvironmentVariable($name,'Process')
  [Environment]::SetEnvironmentVariable($name,$null,'Process')
}
try {
  if ($Action -eq 'Install') {
    if (!$Role -or !$HomeHost) { throw 'Supply the existing role and private hostname.' }
    $shell = Get-ReadingBoxShell
    if (!$DataDirectory) { $DataDirectory = Join-Path $env:LOCALAPPDATA 'Reading Box\feeds' }
    if (!$ReaderProfile) { $ReaderProfile = 'local' }
    if (!$CollectorPort) { $CollectorPort = 4318 }
    if (!(Test-Path -LiteralPath (Join-Path $DataDirectory 'feeds.sqlite') -PathType Leaf)) { throw 'Expected the existing service database.' }
    $data = (Resolve-Path -LiteralPath $DataDirectory).Path
    if ($state -eq $data -or $state.StartsWith($data + '\',[StringComparison]::OrdinalIgnoreCase) -or
        $state.StartsWith($root + '\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Keep the startup directory outside the service data and application.' }
    $auto = Join-Path $StartupFolder 'Reading Box private reader.lnk'
    if ((Test-Path -LiteralPath $state) -or (Test-Path -LiteralPath $auto)) { throw 'Startup already exists. Inspect Status or remove it first.' }
    if ($BrowserProfile -and !$Browser) { throw 'Supply the existing browser executable for a named profile.' }
    if ($Browser) { $Browser = (Resolve-Path -LiteralPath $Browser).Path }
    if ($HomeShortcut) {
      if ($Role -ne 'home' -or [IO.Path]::GetFileName($HomeShortcut) -ne 'Start Reading Box.lnk' -or
        !(Test-Path -LiteralPath $HomeShortcut -PathType Leaf)) { throw 'Choose the existing home Start Reading Box.lnk only.' }
      $HomeShortcut = (Resolve-Path -LiteralPath $HomeShortcut).Path
    }
    $node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $settings = @{role=$Role.ToLowerInvariant(); host=$HomeHost.ToLowerInvariant(); data=$data; profile=$ReaderProfile; port=$CollectorPort}
    if ($Role -eq 'home') {
      if (!$Login) { throw 'Supply the owner Tailscale login on home.' }
      $settings.login = $Login
      $settings.tailscale = (Get-Command tailscale.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    }
    $null = New-Item -ItemType Directory -Path $state
    $links = @{ node=$node; shell=$shell; root=$root; auto=$auto; desktop=$HomeShortcut; browser=$Browser; profile=$BrowserProfile }
    $created = $false
    $edited = $false
    try {
      Write-ReadingBoxFile $config ($settings | ConvertTo-Json -Compress)
      & $node --experimental-strip-types --experimental-sqlite $runner install $state
      if ($LASTEXITCODE -ne 0) { throw 'The private startup preflight failed.' }
      if ($HomeShortcut) {
        Copy-Item -LiteralPath $HomeShortcut -Destination $original
        $links.oldHash = (Get-FileHash -LiteralPath $original).Hash
        if ($links.oldHash -ne (Get-FileHash -LiteralPath $HomeShortcut).Hash) { throw 'Desktop shortcut backup differs.' }
        $edited = $true
        Set-ReadingBoxLink $HomeShortcut 'Open' $shell
        $links.newHash = (Get-FileHash -LiteralPath $HomeShortcut).Hash
      }
      Set-ReadingBoxLink $auto 'Logon' $shell
      $created = $true
      $links.autoHash = (Get-FileHash -LiteralPath $auto).Hash
      Write-ReadingBoxFile $manifest ($links | ConvertTo-Json -Compress)
      # Verify the same account can launch the script under its normal sign-in
      # policy. Do not change execution policy or register an untested shortcut.
      $probe = & $shell -NoLogo -NoProfile -NonInteractive -File $scriptFile -Action Status -StateDirectory $state
      if ($LASTEXITCODE -ne 0 -or ($probe -join '') -ne 'Stopped.') {
        throw 'Normal PowerShell startup policy or status check failed.'
      }
    } catch {
      if ($created) { Remove-Item -LiteralPath $auto }
      if ($edited) { Copy-Item -LiteralPath $original -Destination $HomeShortcut -Force }
      Move-Item -LiteralPath $state -Destination ($state + '-incomplete-' + [Guid]::NewGuid().ToString('N'))
      throw
    }
    Write-Output 'Sign-in startup installed. Use Start to launch now.'
    return
  }
  $links = Read-ReadingBoxFile $manifest
  if ($links.root -ne $root) { throw 'Use the installed startup script.' }
  $node = $links.node
  if ($Action -eq 'Memory') {
    Write-Output 'Current private working sets (MiB)'
    Get-ReadingBoxMemory
    if (Test-Path -LiteralPath $measureOnce) { Write-Output 'Sampling requested for the next sign-in.' }
    if (Test-Path -LiteralPath $measurement) {
      Write-Output 'Last sign-in sample peaks (MiB)'
      Read-ReadingBoxFile $measurement
    }
    return
  }
  if ($Action -eq 'MeasureNextLogon') {
    Write-ReadingBoxFile $measureOnce ''
    Write-Output 'Sampling once at next sign-in. Use Memory after one minute.'
    return
  }
  if ($Action -eq 'Status') {
    $idle = Test-ReadingBoxIdle
    if (!$idle -and (Test-Path -LiteralPath $status)) {
      Read-ReadingBoxFile $status
    } elseif (Test-Path -LiteralPath $pause) { Write-Output 'Paused for maintenance.' }
    elseif (Test-Path -LiteralPath $fault) { Write-Output ('Stopped - ' + [IO.File]::ReadAllText($fault)) }
    elseif (!$idle) { Write-Output 'Starting.' }
    else { Write-Output 'Stopped.' }
    return
  }
  if ($Action -in @('Stop','Pause','Remove')) {
    if ($Action -eq 'Stop') { Write-ReadingBoxFile $stopped '' }
    else { Write-ReadingBoxFile $pause '' }
    Wait-ReadingBoxIdle
    if ($Action -eq 'Remove') {
      if ($links.desktop -and ((Get-FileHash -LiteralPath $links.desktop).Hash -ne $links.newHash -or
          (Get-FileHash -LiteralPath $original).Hash -ne $links.oldHash)) { throw 'Desktop shortcut or backup changed. Inspect before restoring.' }
      if ((Get-FileHash -LiteralPath $links.auto).Hash -ne $links.autoHash) { throw 'Sign-in shortcut changed. Inspect before removing.' }
      if ($links.desktop) {
        Copy-Item -LiteralPath $original -Destination $links.desktop -Force
        if ((Get-FileHash -LiteralPath $links.desktop).Hash -ne $links.oldHash) { throw 'Original shortcut did not restore.' }
      }
      Remove-Item -LiteralPath $links.auto
      Move-Item -LiteralPath $state -Destination ($state + '-retired-' + [Guid]::NewGuid().ToString('N'))
      Write-Output 'Sign-in startup removed. Private settings and shortcut backup retained.'
    }
    return
  }
  if ($Action -eq 'Resume' -and (Test-Path -LiteralPath $pause)) { Remove-Item -LiteralPath $pause }
  if (Test-Path -LiteralPath $pause) { Write-Output 'Paused for maintenance. Use Resume when ready.'; return }
  if ($Action -ne 'Logon') {
    foreach ($flag in @($fault,$stopped)) {
      if (Test-Path -LiteralPath $flag) { Remove-Item -LiteralPath $flag }
    }
  }
  if ((Test-Path -LiteralPath $stopped) -or (Test-Path -LiteralPath $fault)) { return }
  if (Test-ReadingBoxIdle) {
    $arguments = '--experimental-strip-types --experimental-sqlite "' + $runner + '" run "' + $state + '"'
    $supervisor = Start-Process -FilePath $node -WorkingDirectory $root -ArgumentList $arguments -WindowStyle Hidden -PassThru
    # Do not open a browser on the strength of a stale running record.
    $until = [DateTime]::UtcNow.AddSeconds(12)
    do {
      Start-Sleep -Milliseconds 250
      if ($supervisor.HasExited -or !(Test-ReadingBoxIdle)) { break }
    } while ([DateTime]::UtcNow -lt $until)
    if ($supervisor.HasExited -and $supervisor.ExitCode -ne 0) { throw 'Startup check failed. Inspect Status.' }
  }
  if ($Action -eq 'Logon' -and (Test-Path -LiteralPath $measureOnce)) {
    try { Measure-ReadingBoxSignIn }
    catch { Write-Warning 'Memory sampling unavailable. The reader can continue.' }
  }
  if ($Action -eq 'Open') {
    $until = [DateTime]::UtcNow.AddSeconds(110)
    do {
      Start-Sleep -Milliseconds 500
      if ((Test-Path -LiteralPath $fault) -or (Test-Path -LiteralPath $pause)) { return }
      if ((Test-Path -LiteralPath $status) -and (Read-ReadingBoxFile $status).code -eq 'running' -and !(Test-ReadingBoxIdle)) {
        # Go straight to the cached inbox. Its normal update check runs
        # in the background. The explicit update page remains available.
        $url = 'http://localhost:5173/#/subscriptions/inbox'
        if ($links.browser) {
          $argsText = $url
          if ($links.profile) { $argsText = '--profile-directory="' + $links.profile + '" ' + $url }
          Start-Process -FilePath $links.browser -ArgumentList $argsText
        } else { Start-Process $url }
        return
      }
    } while ([DateTime]::UtcNow -lt $until)
    throw 'Reader did not become ready. Check Status.'
  }
} finally {
  foreach ($name in $hiddenNames) { [Environment]::SetEnvironmentVariable($name,$oldValues[$name],'Process') }
}
