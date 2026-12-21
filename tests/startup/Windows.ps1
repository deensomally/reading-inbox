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
  if ($hash -eq (Get-FileHash $linkFile).Hash) { throw 'Unified shortcut unchanged.' }
  $link = (New-Object -ComObject WScript.Shell).CreateShortcut($linkFile)
  if (!$link.Arguments.Contains('-Action Open')) { throw 'Wrong desktop action.' }
  if ((Get-FileHash (Join-Path $state 'original.lnk')).Hash -ne $hash) { throw 'Original link not backed up.' }
  & $scriptFile -Action Remove @settings
  if ((Test-Path $auto) -or $hash -ne (Get-FileHash $linkFile).Hash) { throw 'Desktop restore failed.' }
  Write-Output 'Home route check, desktop launcher, backup and exact restoration passed.'
} finally {
  $env:Path = $oldPath
}
exit 0
