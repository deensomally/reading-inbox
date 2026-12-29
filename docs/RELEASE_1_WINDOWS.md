# Reading Box 1.0 · One coordinated upgrade

**Wait for owner approval.** The two Windows-local sessions should take turns in the order below. Use the same approved release and tree on both machines. No cloud deployment. Preserve the working PR #20 folders, old launchers, previous backups, browser profiles, site storage, installation identities and private addresses. Keep all private details in local notes outside the checkout and cloud sync. Never put credentials, database contents, login names, exports, usage records or private URLs into a PR.

## 1 · Prepare both computers

- Use the existing standard Windows account, Node 24, the exact approved archive and a **new** application folder on each computer. Verify its SHA-256 against the handover before extracting. If using Git, compare both `git rev-parse HEAD` and `git rev-parse HEAD^{tree}` to the approved identifiers. Do not build over a running folder. Keep the previous source intact. Use the known tree if a later approved merge has a different ZIP.
- Record each current data directory, hybrid role and profile, overrides, collector port, shortcuts, running processes, startup entries, paired origins and browser profile. Use the same values in every terminal. Identify any older **Reading Box** login task or watchdog. Save its definition and previous enabled state. Suspend only that launch mechanism during the switch. Keep unrelated tasks, computer access, Tailscale, Ollama, firewall and power settings unchanged.
- At home compare `tailscale status --json`, `tailscale serve status --json` and `tailscale funnel status` privately against the installed hostname, owner login and access policy. Keep owner-only HTTPS on port 443, proxying the reader at `http://127.0.0.1:5173` only. Stop if the route is shared, uses Funnel or differs from the expected private origin. Never reset Serve, forward Ollama, publish the collector, expose a LAN listener or change router settings.
- Use the original Brave profiles and installed Pixel PWA. Let pending edits reach their own services. Open both laptop origins and check **Menu → Synchronisation**. From the **old laptop** directory run `npm.cmd run feeds -- hybrid-sync` then `npm.cmd run feeds -- hybrid-status`. Resolve pending or failed sync before continuing. Confirm home, laptop and Pixel agree on examples. Make private OPML and JSON safeguards. Restricted content is omitted. These safeguards cannot replace full stopped backups.
- Record current active **and inactive** publication counts, folders, article count, a Saved and Archived overlap, progress in a long article, attribution and references on accepted readings, paired devices, appearance and depth choices. Record paid pause, usage, cap and every unresolved reservation with the existing private read-only procedure. Preserve separate ledgers and signing keys. Record the current home preparation switches, buffer sizes, daily allowance, schedule and reading depths. Preserve deliberate settings, including active automatic preparation. If background work needs a temporary pause for maintenance, record that separately and restore the chosen settings after verification.
- In the **new** folder, use `node --version`, `npm.cmd ci`, `npm.cmd audit`, `npm.cmd run build` and `npm.cmd run qwen:check`. Check every exit code. Leave external keys unset. Compare the existing tag and full digest to [the pinned build](LOCAL_QWEN.md#reviewed-model-and-settings). Only metadata is needed. Stop on any unexpected mismatch, vulnerability or build failure. Keep the local-only configuration and existing opt-in unchanged. Never run a pull, model timing, paid activation, generation or backfill to rehearse an upgrade. Open the [offline preview](RELEASE_1.md#verification) in a separate test context if needed.

## 2 · Stop and back up laptop, then home

Keep laptop stopped until home passes. Close reader tabs after pending edits drain. Stop the old laptop reader intentionally, then make and verify the laptop backup. On home stop only the old dedicated foreground Reading Box Serve session, if present, then stop its reader. Keep an exact existing persistent private proxy in place. Use Ctrl+C for foreground consoles or their verified graceful stop action. Confirm no old collector or watcher remains. Do not kill arbitrary Node processes.

On each PC, set the original values of `READING_BOX_DATA_DIR`, `READING_BOX_PROFILE` and `READING_BOX_PORT` privately. Defaults are `%LOCALAPPDATA%\Reading Box\feeds`, `local` and `4318`. Inspect paths before use. **Never transfer databases between machines.** Verify a fresh copy of each entire stopped data directory, including sidecars, policy files, signing material and settings. Use local, user-private, non-synchronising storage. Keep earlier copies.

```powershell
$ErrorActionPreference = 'Stop'
$data = $env:READING_BOX_DATA_DIR
if (!$data) { $data = Join-Path $env:LOCALAPPDATA 'Reading Box\feeds' }
$data = (Resolve-Path -LiteralPath $data).Path
if (!(Test-Path -LiteralPath (Join-Path $data 'feeds.sqlite') -PathType Leaf)) {
  throw 'Locate the original service database before proceeding.'
}
$copy = Join-Path $env:LOCALAPPDATA ('Reading Box backups\v1-' + [guid]::NewGuid())
if ((Test-Path -LiteralPath $copy) -or $copy.StartsWith($data + '\',[StringComparison]::OrdinalIgnoreCase)) {
  throw 'Choose a new private location outside the service directory.'
}
function Get-ReadingBoxManifest([string]$Root) {
  Get-ChildItem -LiteralPath $Root -Force -Recurse | ForEach-Object {
    if ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Review a linked path before copying.' }
    $name = $_.FullName.Substring($Root.Length)
    if ($_.PSIsContainer) { 'directory ' + $name }
    else { '{0} {1} {2}' -f $name,$_.Length,(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash }
  } | Sort-Object
}
$before = @(Get-ReadingBoxManifest $data)
New-Item -ItemType Directory -Path (Split-Path -Parent $copy) -Force | Out-Null
Copy-Item -LiteralPath $data -Destination $copy -Recurse -Force
if ((Compare-Object $before @(Get-ReadingBoxManifest $copy)) -or
    (Compare-Object $before @(Get-ReadingBoxManifest $data))) { throw 'Changed source or incomplete backup.' }
Write-Output "Verified stopped backup at $copy"
```

Leave the verified copy untouched. Never launch a collector against it. In the new folder use `npm.cmd run essence:report` privately before and after starting home. This opens the existing database read-only. Compare current accepted, eligible, missing reasons and any measured processing times. Missing observations are unknown. Verify that the current automatic switches, opt-in, cap and accounting match the private notes.

## Choose the Windows startup host

Use the same shell for installation, sign-in, the home shortcut and maintenance. Existing Windows PowerShell 5.1 installations keep that host. If its normal policy blocks scripts, leave that policy in place. Where the local policy permits PowerShell 7, use the stable system installation in Program Files. Never change execution policy, strip download protection or use a process policy override. If either policy or signature verification fails, stop and keep the working installation.

Before the switch, rehearse on a disposable copy and private test shortcuts. From an ordinary Windows console check the Microsoft signature before starting the shell. These commands can be entered interactively without running a script in Windows PowerShell.

```powershell
$pwsh = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'PowerShell\7\pwsh.exe'
$sig = Microsoft.PowerShell.Security\Get-AuthenticodeSignature -LiteralPath $pwsh -ErrorAction Stop
if ($sig.Status -eq 'Valid' -and $sig.SignerCertificate.GetNameInfo('SimpleName', $false) -eq 'Microsoft Corporation') {
  & $pwsh -NoLogo -NoProfile
} else { throw 'Check the Microsoft-signed PowerShell 7 installation.' }
```

In the new console verify a stable 7.x version, inspect Get-ExecutionPolicy -List and confirm Process is Undefined. Resolve all installation variables again in that console. Run the normal commands below from the verified release folder. The installer checks the actual host and uses its absolute path for the independent Status process and both managed shortcuts. Inspect their targets and the shell entry in links.json. A failed check must leave no new startup link and must restore the original desktop shortcut. Do not start the service after a failed installation. Use Remove from the same shell to undo a successful registration. An existing registration requires controlled removal before changing hosts.

## 3 · Home

Use the following from the new folder. Use the actual existing **Start Reading Box.lnk** location. Resolve the current Brave executable and exact profile directory from the original launcher or the paired browser's profile path. The profile directory is usually `Default` or `Profile 1`, independent of its display name. Keep existing user-data directory customisations. If the current launcher has a different format or a nonstandard browser command, preserve it separately and verify the correct way to open the paired profile before switching. Never overwrite an unrelated shortcut.

```powershell
$launch = '.\tools\ReadingBox-Startup.ps1'
$ts = tailscale status --json | ConvertFrom-Json
$homeName = $ts.Self.DNSName.TrimEnd('.').ToLowerInvariant()
$login = $ts.User.($ts.Self.UserID.ToString()).LoginName
$link = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'Start Reading Box.lnk'
# $brave and $profileDirectory are the previously verified local values.
if (!$brave -or !$profileDirectory) { throw 'Verify the existing browser and paired profile first.' }
& $launch -Action Install -Role home -DataDirectory $data -HomeHost $homeName -Login $login -HomeShortcut $link -Browser $brave -BrowserProfile $profileDirectory
& $launch -Action Start
& $launch -Action Status
```

Allow time for sign-in dependencies. Check **Status** until `code=running`, `connection=existing` and `model=True`. The model indicator means the local inventory endpoint responded. The separate pin check verifies the exact model. Verify one collector, only loopback listeners and the original policy and private proxy. Do not run the old launcher, a second Serve command or `npm run reading-box` alongside the supervisor. The sign-in link runs hidden without opening a browser. The unified desktop shortcut starts the same supervisor if needed and opens the local reader. Its original shortcut bytes are backed up before editing.

Open `http://localhost:5173/api/open.html` in the existing paired Brave profile. Accept **Update Reading Box** from the inbox when offered. Return to `/#/subscriptions/inbox`. Verify the correct library, first opening in Essences, All articles, filters, Back and the prior reader improvements. A restored tab can keep an earlier view. Check an existing cached Brief, supporting passages, Original and retained position without requesting new generation. Verify the measurements, unchanged preferences and accounting. Allow for genuine deliveries during the upgrade. Pause and investigate unexpected differences before continuing.

## 4 · Laptop and Pixel

In the laptop's new folder, set `$data` to the **laptop's own** verified directory and `$homeName` to the existing home hostname, with no scheme, port or slash. Retain the original profile and service port overrides.

```powershell
$launch = '.\tools\ReadingBox-Startup.ps1'
& $launch -Action Install -Role laptop -DataDirectory $data -HomeHost $homeName
& $launch -Action Start
& $launch -Action Status
```

1. Confirm `code=running`, `role=laptop` and `connection=local`. Keep **Local Reading Box** and **Remote Reading Box** exactly as installed. Refresh Local via `http://localhost:5173/api/open.html`. Verify the original laptop identity, on-demand-only generation and independent data. Sync twice with home using the commands above. Expect no unexpected pending changes, duplicate publications or reset fields.
2. Refresh Remote using `https://<existing-home-name>/api/open.html`. Check the original paired private origin, home readings and shared state. Verify local and remote controls separately. Preserve the chosen waiting experience. For one list, select **Application settings → Default feed → One feed** separately on home, Local and Remote. Check automatic scrolling.
3. With Tailscale connected on Pixel, use the same private launch URL in the paired Chrome profile. Return to the installed app, apply the offered update at the inbox, and allow retained readings to arrive. Keep the app installed. For the same list on the phone, choose **Application settings → Default feed → One feed** in the installed app. Check headlines with and without Essences, light and dark mode, large text, touch targets, disappearing header, Back, scrolling, reduced motion and TalkBack. Reopen a previously cached reading in the installed app offline. Use the inbox for offline starts, not the network-only update page. Reconnect and check the original reading position and sync.
4. Verify a reversible bookmark or archive change across readers with permission, then undo it. Recheck paired devices, independent flags, caches, reservations and pending changes. Use the fictional preview for waiting and cancellation. Avoid real preparation and removal just to test the upgrade.
5. On both Windows installations test **Pause**, **Status**, **Resume** and a repeat **Start**. Confirm one collector. Check automatic startup at the next normal sign-in without forcing a reboot, changing power settings or terminating remote access. Keep the verified backups and old application folders. Record the actual result and any manual checks still outstanding.

## Maintenance and rollback

Run `.\tools\ReadingBox-Startup.ps1 -Action Status` in the installed folder. Use the following actions on the same script under the installing account.

| Action   | Effect                                                                                                                                                                    |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Stop`   | Stop the owned reader and temporary private proxy. Stay stopped across logins until an explicit `Start` or desktop launch.                                                |
| `Pause`  | Keep maintenance in effect across logins and desktop launches. Wait for the stop before copying files.                                                                    |
| `Resume` | Clear maintenance and start. Check status and identity first.                                                                                                             |
| `Start`  | Start without a browser. Does not override maintenance.                                                                                                                   |
| `Open`   | Start if needed and open the local browser.                                                                                                                               |
| `Remove` | Stop, remove the unchanged sign-in link and restore the backed-up desktop shortcut if managed. Retain the retired private startup folder. No library or browser deletion. |

The supervisor checks for a conflicting private route before binding, then permits local reading even if Ollama or private access is late. See [the desktop guide](DESKTOP_READING.md) for automatic reconnection and the optional sign-in memory check. It rechecks connectivity and never creates public exposure. A home Serve conflict stops recovery for inspection. It retries unexpected child exits after 5, 15, 45, 120 and 300 seconds. A sixth consecutive failure stops retries. A healthy 30-minute run restores the retry allowance. After correcting a fault, use **Start**. If the supervisor itself exits, its reader stops. The reader needs a live supervisor's confirmation after locking the directory and before opening the library. **Pause** checks that both locks have been released. If the collector is still closing or another launcher owns the library, wait and check the actual processes before copying anything. Keep both lock files in place. Use **Start** or the next sign-in for recovery. A pre-existing persistent Serve route remains untouched. Check that the reader is listening before using it.

If the normal Windows policy blocks sign-in, do not weaken execution policy. Keep the previous working launcher and diagnose locally. Check the private state under `%LOCALAPPDATA%\Reading Box\startup-1`. An edited shortcut or mismatched backup requires local comparison before restoration. Keep both copies.

For a necessary rollback pause laptop, then home. Preserve both current directories and unsent browser work. Remove the new sign-in hooks with **Remove**. Restore the old launchers and the prior enabled state of any previous Reading Box sign-in tasks. Use the earlier release with separate working copies of its own matching verified backups only after reconciling later changes, including accounting. Do not roll one database backwards while the other is syncing, erase browser storage, overwrite a backup, replay old reservations or start two collectors. An old installation cannot resume a 1.0 manual batch. Keep both updated directories available for recovery.
