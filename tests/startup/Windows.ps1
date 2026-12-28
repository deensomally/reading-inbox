# Run only in the hosted Windows job, after building the production reader.
# Every link, library, startup folder and test route is disposable.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or !$env:RUNNER_TEMP) { throw 'Use the hosted test runner.' }
$work = (New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP ('Test Reading Box ' + [guid]::NewGuid()))).FullName
$folder = (New-Item -ItemType Directory -Path (Join-Path $work 'Test Startup')).FullName
$state = Join-Path $work 'Test Settings'
$scriptFile = (Resolve-Path 'tools\ReadingBox-Startup.ps1').Path
$auto = Join-Path $folder 'Reading Box private reader.lnk'
$settings = @{StateDirectory=$state;StartupFolder=$folder}
$hostName = 'desk.example.ts.net'
function Assert-StartupHost([string]$Expected, [string]$Desktop) {
  $links = Get-Content -Raw (Join-Path $state 'links.json') | ConvertFrom-Json
  if ($links.shell -ne $Expected) { throw 'Unexpected registered shell.' }
  foreach ($path in @($auto,$Desktop)) {
    if (!$path) { continue }
    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($path)
    $mode = if ($path -eq $auto) { 'Logon' } else { 'Open' }
    $arguments = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -File "' + $scriptFile + '" -Action ' + $mode + ' -StateDirectory "' + $state + '"'
    if ($shortcut.TargetPath -ne $Expected -or $shortcut.Arguments -ne $arguments) {
      throw 'The shortcut changed host, policy or arguments.'
    }
  }
}
$desktopShell = Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\powershell.exe'
function Wait-TestReader {
  $until = [DateTime]::UtcNow.AddSeconds(55)
  do {
    Start-Sleep -Milliseconds 450
    $current = & $scriptFile -Action Status @settings
    if ($current.code -eq 'running' -and $current.reader) { return $current }
    if (Test-Path (Join-Path $state 'faulted')) { throw ('Supervisor fault ' + $current) }
  } while ([DateTime]::UtcNow -lt $until)
  throw 'Local reader did not become ready.'
}
function Assert-Idle {
  $current = & $scriptFile -Action Status @settings
  if ($current -notin @('Stopped.','Paused for maintenance.')) { throw 'Unwanted restart.' }
}
$localLink = Join-Path $work 'Local Reading Box.url'
$remoteLink = Join-Path $work 'Remote Reading Box.url'
'local' | Set-Content $localLink
'remote' | Set-Content $remoteLink
$data = Join-Path $work 'Portable'
node tests/startup/library.ts $data laptop
if ($LASTEXITCODE -ne 0) { throw 'Replica fixture failed' }
$env:READING_BOX_HYBRID = 'home'
$env:READING_BOX_TAILNET_HOST = 'not-the-laptop.example.ts.net'
$env:OPENAI_API_KEY = 'must-be-ignored'
try {
  & $scriptFile -Action Install -Role laptop -HomeHost $hostName -DataDirectory $data -CollectorPort 54318 @settings
  Assert-StartupHost $desktopShell
  & {
    # Isolate the launcher's functions and use only fictional counters.
    $null = . $scriptFile -Action Status @settings
    $sample = Get-ReadingBoxMemory -Rows @(
      [pscustomobject]@{Name='ollama';IDProcess=100;WorkingSetPrivate=14MB}
      [pscustomobject]@{Name='ollama app';IDProcess=101;WorkingSetPrivate=4MB}
      [pscustomobject]@{Name='llama-server';CreatingProcessID=100;WorkingSetPrivate=5MB}
      [pscustomobject]@{Name='llama-server#1';CreatingProcessID=900;WorkingSetPrivate=70MB}
      [pscustomobject]@{Name='tailscale';WorkingSetPrivate=2MB}
      [pscustomobject]@{Name='tailscale-ipn';WorkingSetPrivate=6MB}
      [pscustomobject]@{Name='tailscaled';WorkingSetPrivate=7MB}
      [pscustomobject]@{Name='tailscaled#1';WorkingSetPrivate=10MB}
    )
    if ($sample.OllamaMiB -ne 23 -or $sample.TailscaleMiB -ne 25 -or $sample.CombinedMiB -ne 48) {
      throw 'Incorrect private working sets.'
    }
    if ((Get-ReadingBoxMemory -Rows @()).CombinedMiB -ne 0) { throw 'Unexpected idle memory.' }
  }
  & $scriptFile -Action MeasureNextLogon @settings
  $once = Join-Path $state 'measure-once'
  if (!(Test-Path -LiteralPath $once)) { throw 'Missing sign-in sampling request.' }
  Remove-Item -LiteralPath $once
  if ($env:OPENAI_API_KEY -ne 'must-be-ignored') { throw 'Parent process changed.' }
  if ((Get-Content -Raw (Join-Path $state 'startup.json')).Contains('must-be-ignored')) { throw 'Unexpected inheritance.' }
  $link = (New-Object -ComObject WScript.Shell).CreateShortcut($auto)
  if (!$link.Arguments.Contains('-Action Logon') -or !$link.Arguments.Contains('-WindowStyle Hidden')) { throw 'Wrong logon link.' }
  $launched = Start-Process -FilePath $link.TargetPath -ArgumentList $link.Arguments -WindowStyle Hidden -PassThru
  if (!$launched.WaitForExit(30000)) { throw 'The sign-in command did not exit.' }
  if ($launched.ExitCode -ne 0) { throw 'The generated sign-in command failed.' }
  $first = Wait-TestReader
  if ($first.role -ne 'laptop' -or $first.connection -ne 'local') { throw 'Wrong role.' }
  & $scriptFile -Action Start @settings
  if ((Wait-TestReader).reader -ne $first.reader) { throw 'Repeated launch started another service.' }
  if ((Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:5173/api/open.html').StatusCode -ne 200) { throw 'Reader did not respond.' }
  # Terminate only the matching child of this scratch installation.
  $child = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $first.reader)
  $parent = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $first.supervisor)
  if ($child.ParentProcessId -ne $first.supervisor -or !$child.CommandLine.Contains('main.ts') -or
      !$parent.CommandLine.Contains($state) -or !$parent.CommandLine.Contains('startup.ts')) { throw 'Unexpected child owner.' }
  Stop-Process -Id $first.reader -Force -ErrorAction Stop
  $deadline = [DateTime]::UtcNow.AddSeconds(45)
  do {
    Start-Sleep -Milliseconds 550
    $next = & $scriptFile -Action Status @settings
    if ($next.code -eq 'running' -and $next.reader -and $next.reader -ne $first.reader) { break }
  } while ([DateTime]::UtcNow -lt $deadline)
  if (!$next.reader -or $next.reader -eq $first.reader -or $next.supervisor -ne $first.supervisor) { throw 'No recovery.' }
  & $scriptFile -Action Pause @settings
  & $scriptFile -Action Logon @settings
  & $scriptFile -Action Start @settings
  Assert-Idle
  & $scriptFile -Action Resume @settings
  $null = Wait-TestReader
  & $scriptFile -Action Stop @settings
  & $scriptFile -Action Logon @settings
  Assert-Idle
} finally {
  Remove-Item Env:OPENAI_API_KEY
  if (Test-Path (Join-Path $state 'links.json')) { & $scriptFile -Action Remove @settings }
}
if ((Test-Path $auto) -or !(Test-Path (Join-Path $data 'feeds.sqlite')) -or
    (Get-Content $localLink) -ne 'local' -or (Get-Content $remoteLink) -ne 'remote') { throw 'Laptop files changed.' }
Write-Output 'Laptop sign-in, duplicate launch, crash recovery, pause, resume, stop, shortcuts and removal passed.'

$oldPath = $env:Path
try {
  # A fake executable only supports the two read-only route checks.
  $exe = Join-Path $work 'tailscale.exe'
  Add-Type -OutputAssembly $exe -OutputType ConsoleApplication -TypeDefinition @'
using System;
class TestTail {
  public static int Main(string[] args) {
    switch(String.Join(" ",args)){
      case "status --json": Console.WriteLine("{\"BackendState\":\"Running\",\"Self\":{\"DNSName\":\"desk.example.ts.net.\"}}");return 0;
      case "serve status --json": Console.WriteLine("{\"TCP\":{\"443\":{\"HTTPS\":true}},\"Web\":{\"desk.example.ts.net:443\":{\"Handlers\":{\"/\":{\"Proxy\":\"http://127.0.0.1:5173\"}}}}}");return 0;
    }
    return 1;
  }
}
'@
  $env:Path = $work + ';' + $oldPath
  if ((Get-Command tailscale.exe).Source -ne $exe) { throw 'Expected the fixture.' }
  $data = Join-Path $work 'Desktop'
  node tests/startup/library.ts $data home
  if ($LASTEXITCODE -ne 0) { throw 'Home fixture failed' }
  $linkFile = Join-Path $work 'Start Reading Box.lnk'
  $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($linkFile)
  $shortcut.TargetPath = (Get-Command node.exe).Source
  $shortcut.Save()
  $hash = (Get-FileHash $linkFile).Hash
  & $scriptFile -Action Install -Role home -HomeHost $hostName -Login 'reader@example.test' -DataDirectory $data -HomeShortcut $linkFile @settings
  Assert-StartupHost $desktopShell $linkFile
  if ($hash -eq (Get-FileHash $linkFile).Hash) { throw 'Unified shortcut unchanged.' }
  $link = (New-Object -ComObject WScript.Shell).CreateShortcut($linkFile)
  if (!$link.Arguments.Contains('-Action Open')) { throw 'Wrong desktop action.' }
  if ((Get-FileHash (Join-Path $state 'original.lnk')).Hash -ne $hash) { throw 'Original link not backed up.' }
  & $scriptFile -Action Remove @settings
  if ((Test-Path $auto) -or $hash -ne (Get-FileHash $linkFile).Hash) { throw 'Desktop restore failed.' }
  Write-Output 'Home route check, desktop launcher, backup and exact restoration passed.'

  # Exercise the real stable host, even though this fixture runs under 5.1.
  # No shell on PATH (including an unrelated pwsh.exe) should be selected.
  $pwshExe = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'PowerShell\7\pwsh.exe'
  $sig = Microsoft.PowerShell.Security\Get-AuthenticodeSignature -LiteralPath $pwshExe
  if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.GetNameInfo('SimpleName',$false) -ne 'Microsoft Corporation') {
    throw 'Expected a signed PowerShell 7 installation.'
  }
  Copy-Item -LiteralPath $exe -Destination (Join-Path $work 'pwsh.exe')
  $common = @('-NoLogo','-NoProfile','-NonInteractive','-File',$scriptFile,'-StateDirectory',$state,'-StartupFolder',$folder)
  try {
    & $pwshExe @common -Action Install -Role home -HomeHost $hostName -Login 'reader@example.test' -DataDirectory $data -HomeShortcut $linkFile
    if ($LASTEXITCODE -ne 0) { throw 'PowerShell 7 install or Status failed.' }
    Assert-StartupHost $pwshExe $linkFile
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut($auto)
    $started = Start-Process -FilePath $link.TargetPath -ArgumentList $link.Arguments -WindowStyle Hidden -PassThru
    if (!$started.WaitForExit(30000) -or $started.ExitCode -ne 0) { throw 'PowerShell 7 sign-in failed.' }
    $running = Wait-TestReader
    if ($running.role -ne 'home' -or $running.connection -ne 'existing') { throw 'Unexpected private route.' }
    & $pwshExe @common -Action Pause
    if ($LASTEXITCODE -ne 0) { throw 'PowerShell 7 pause failed.' }
    Assert-Idle
  } finally {
    if (Test-Path (Join-Path $state 'links.json')) {
      & $pwshExe @common -Action Remove
      if ($LASTEXITCODE -ne 0) { throw 'PowerShell 7 removal failed.' }
    }
  }
  if ((Test-Path $auto) -or $hash -ne (Get-FileHash $linkFile).Hash) { throw 'PowerShell 7 restore failed.' }
  Write-Output 'Signed PowerShell 7 logon, home shortcut, private route, pause and restoration passed.'

  # Keep the installer unchanged and fail its child Status check in isolation.
  # A nonzero result must undo both links, even after a successful preflight.
  $scratch = (New-Item -ItemType Directory -Path (Join-Path $work 'Status fixture\tools') -Force).FullName
  $copy = Join-Path $scratch 'ReadingBox-Startup.ps1'
  Copy-Item -LiteralPath $scriptFile -Destination $copy
  @'
import { writeFileSync } from "node:fs";
if (process.argv[2] === "idle") {
  writeFileSync(new URL("checked", import.meta.url), "status");
  process.exitCode = 1;
}
'@ | Set-Content -Encoding Ascii -LiteralPath (Join-Path $scratch 'startup.ts')
  $failure = '-NoLogo -NoProfile -NonInteractive -File "' + $copy + '" -Action Install -Role home -HomeHost ' +
    $hostName + ' -Login reader@example.test -DataDirectory "' + $data + '" -HomeShortcut "' + $linkFile +
    '" -StartupFolder "' + $folder + '" -StateDirectory "' + $state + '"'
  $failed = Start-Process -FilePath $pwshExe -ArgumentList $failure -WindowStyle Hidden -PassThru
  if (!$failed.WaitForExit(30000) -or $failed.ExitCode -eq 0 -or !(Test-Path (Join-Path $scratch 'checked')) -or
      (Test-Path $auto) -or (Test-Path $state) -or $hash -ne (Get-FileHash $linkFile).Hash) {
    throw 'Failed Status did not roll back the PowerShell 7 registration.'
  }
  Write-Output 'Failed PowerShell 7 Status rolled back both links.'
} finally {
  $env:Path = $oldPath
}
exit 0
