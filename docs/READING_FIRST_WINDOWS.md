# Milestone 10 · Windows and Pixel handover

**Review package only.** Use this procedure on the physical devices after approval. Both Windows services and all three readers are already paired. Keep those installations, accounts, libraries and identities. The [original installation guide](HYBRID_PLAN.md) covers enrolment and recovery, which are separate from this update.

## Review without touching an installation

1. Use a separate source folder. Verify the approved full SHA in GitHub and compare `git rev-parse HEAD` and `git rev-parse HEAD^{tree}` with the reviewed release (quote `'HEAD^{tree}'` in PowerShell). With a source ZIP, use the exact commit archive and verify the extracted files against the Git tree. Never substitute a moving branch ZIP. Keep the previous source, launchers and backups.
2. In that folder use `node --version` (24.x), `npm.cmd ci` and `npm.cmd audit`. Stop on a failure. Do not use automatic dependency fixes or run a different AI launch mode. Use the [disposable preview](READING_FIRST.md#try-the-reader) for a rehearsal in Guest. No private directory or real publisher is required.
3. Do not rerun hardware benchmarks or download a model for this upgrade. In the real Windows account, with the existing local Ollama service running, use `npm.cmd run qwen:check` on **each** machine. Confirm the [exact existing tag, full digest, quantisation and context](LOCAL_QWEN.md#reviewed-model-and-settings). Report a mismatch and stop. Keep all Ollama listeners on loopback, cloud features disabled, and API keys unset.

## Before switching versions

- Record the installed source, launch command, local user, data directory, profile, ports, existing home DNS name, Serve mapping, browser profiles and local/remote shortcuts privately. Confirm the laptop and home services are current with each other. Let the phone and each browser send queued reading changes. Check **Manage subscriptions → Sync with home** on the local laptop. Verify no unexpected pending work with `npm.cmd run feeds -- hybrid-status`. In a second terminal use the correct installation folder, profile, data directory and port.
- On each installation, record active/inactive subscription and article counts, folder paths, saved and archived overlaps, a position in a long article, a permitted Original, one accepted reading with its references and appearance. Check the installation's local opt-in. Record its paid pause, cap, ledger totals and outstanding reservations through the existing private read-only process. Preserve all accounting, including unresolved charges. Keep these notes, article details, exports and codes out of Git and shared logs.
- Make private JSON library and OPML safeguards. They omit restricted data and do not replace a stopped service backup or the original browser storage. Keep the original Brave profiles and the installed phone PWA. Do not sign out, revoke, clear site data, reinstall, pair again or reset sync.
- Close the readers only once edits have reached their own service. Stop the laptop reader, then the dedicated home Reading Box Serve session if applicable, then the home reader (Ctrl+C in the respective foreground windows). Preserve unrelated services, access controls, routing and remote control. Check that no collector still owns either directory. Keep the laptop stopped while bringing up home first.

### Verify both backups privately

On each PC, set the actual existing `READING_BOX_DATA_DIR`, `READING_BOX_PROFILE` and any custom `READING_BOX_PORT` in **every** relevant PowerShell session. Defaults are the current user's `%LOCALAPPDATA%\Reading Box\feeds`, profile `local` and port 4318. If a path or profile is uncertain, resolve it from the old launcher and operating service before proceeding. Never transfer a database, signing key or browser profile between PCs.

Take a fresh copy of the **entire stopped directory**, including settings, SQLite sidecars, verification and policy files. Use a new user-private folder outside the checkout, live directory and syncing storage. The example assumes the default backup location below is outside the chosen source. Keep earlier copies.

```powershell
$ErrorActionPreference = 'Stop'
$data = $env:READING_BOX_DATA_DIR
if (!$data) { $data = Join-Path $env:LOCALAPPDATA 'Reading Box\feeds' }
$data = (Resolve-Path -LiteralPath $data).Path
if (!(Test-Path -LiteralPath (Join-Path $data 'feeds.sqlite') -PathType Leaf)) {
    throw 'Stop and locate the original database.'
}
$copy = Join-Path $env:LOCALAPPDATA ('Reading Box backups\M10-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
if ((Test-Path -LiteralPath $copy) -or $copy.StartsWith($data + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Choose a new private backup destination outside the source.'
}
function Get-ReadingBoxFiles([string]$Root) {
    Get-ChildItem -LiteralPath $Root -File -Force -Recurse | ForEach-Object {
        $sha = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash
        '{0} {1} {2}' -f $_.FullName.Substring($Root.Length), $_.Length, $sha
    } | Sort-Object
}
$before = @(Get-ReadingBoxFiles $data)
New-Item -ItemType Directory -Path (Split-Path -Parent $copy) -Force | Out-Null
Copy-Item -LiteralPath $data -Destination $copy -Recurse -Force
if ((Compare-Object $before @(Get-ReadingBoxFiles $copy)) -or
    (Compare-Object $before @(Get-ReadingBoxFiles $data))) {
    throw 'Backup mismatch or changing source. Keep the service stopped.'
}
Write-Output "Backup verified at $copy"
```

Keep the verified copy untouched. Keep browser storage in place. Work with the original data path for the upgrade. Do not point a test reader at the backup.

## Read-only home diagnostic

After the backup, in the new source folder and with the existing home data/profile settings, run the first command for totals or the second for private matching. It also works against the preceding hybrid schema before first launch. Use a private terminal with transcripts off.

```powershell
npm.cmd run essence:report
npm.cmd run essence:report -- --match
```

For `--match` type a distinctive fragment of each headline in the original phone screenshots, one per line, then a blank line. Up to 20 entries are compared locally and case-insensitively. Do not put titles in command arguments or share the terminal. The report uses **input line numbers**. Read `titleMatches` first. Zero is unidentifiable, multiple hits are ambiguous. Use a more precise fragment when needed. The command opens a read-only SQLite transaction. It does not open the migrating service, fetch articles, contact a model, write jobs or collect payment.

| Output                          | Interpretation                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status.accepted`               | Distinct permitted, current Essences under supported reviewed engines. Multiple cached versions, Brief, Understanding and simulations do not inflate it.                                                                                                                                                                                                                                        |
| `eligibleMissing` and `missing` | Source eligibility and current reasons for no accepted result. A source can be eligible yet have a failed review. Read `initial_subscription`, `withheld_*`, retry exhaustion, active, delayed, paused, outside-window and pre-activation counts separately.                                                                                                                                    |
| `status.excluded`               | First blocking cause, separating publisher or use restrictions, withdrawal, no retained text, extraction/storage limits, excessive source length and insufficient evidence.                                                                                                                                                                                                                     |
| `matches`                       | Current reason, eligibility, recorded disposition where available and attempt count by input number. This cannot reconstruct a discarded response or prove what was on a device at an earlier date.                                                                                                                                                                                             |
| `arrivals`                      | First observed articles by UTC date. Excludes initial batches from subscription and reactivation. Earlier databases use the earliest cohort per feed and after its recorded gap, including singletons. Averages exclude partial first and current days, include days with zero observed arrivals and use today's retained permissions. Extra revisions and missing observations remain unknown. |
| `measured` and `workload`       | Recent generation, shortening and review means, outcomes, accepted readings per active hour and projected fresh minutes. The older database may have no phase timings. A projection needs at least five timed reviews. Blank or null is insufficient history. Scenarios are illustrative.                                                                                                       |

Repeat after start and after several normal days. Compare the **home** figure to the home menu. An offline device may only have a subset. Never infer all missing readings from backlog size or equate the number of readings at all depths with Essence availability.

## Home first

1. Preserve the existing Tailscale identity and private name. Check `tailscale serve status` and `tailscale funnel status` locally. Preserve unrelated routes and restrict HTTPS to authorised devices. No public listener, Funnel, router changes, model port or service API proxy.
2. From the approved folder, use the same verified home settings. The supplied launcher keeps the existing hybrid roles, reader port 5173 and 25-cent installation limit. It clears provider keys for the process. It never selects the external beta. Confirm the owner login and host privately before launching.

```powershell
$status = tailscale status --json | ConvertFrom-Json
$homeName = $status.Self.DNSName.TrimEnd('.').ToLowerInvariant()
$login = $status.User.($status.Self.UserID.ToString()).LoginName
.\tools\Hybrid-Reader.ps1 -Role home -HomeHost $homeName -Login $login
```

3. Verify one collector, the original data path, loopback listeners and the **local Qwen, no paid providers** startup message. Keep this console running. Restore only the dedicated existing Tailscale Serve mapping to `http://127.0.0.1:5173` if it was stopped. When using the earlier foreground mapping on a free dedicated port, run `tailscale serve --https=443 http://127.0.0.1:5173` in a second terminal. Do not reset global Serve configuration.
4. In the existing Brave profile open `http://localhost:5173/api/open.html` while online. Accept a pending application update in the inbox. No Developer Tools or manual cache clearing. Check pairing, **Menu → Synchronisation**, private export safeguards, reading samples and unchanged paid state. The home service must be awake and running for polling and automatic inference, even with every browser closed. Keep **Prepare older articles as I read** off until deliberately testing it.

## Laptop and Pixel

- **Laptop Local Reading Box.** Confirm the laptop's own populated directory before launching. From the approved folder, set `$homeName` to the existing home MagicDNS hostname (no scheme or slash). Run `.\tools\Hybrid-Reader.ps1 -Role laptop -HomeHost $homeName`. Check the laptop role and the exact local origin, `http://localhost:5173/api/open.html`. Use the original paired profile. Run `npm.cmd run feeds -- hybrid-sync` and `npm.cmd run feeds -- hybrid-status` from a second correctly configured terminal. Existing browser, service pairings and local shortcuts stay in place. Expect laptop availability counts and no automatic worker.
- **Laptop Remote Reading Box.** On the existing private HTTPS origin, open `/api/open.html` once while online. Verify the same home collection and home preparation settings. Keep the local and remote bookmarks separate.
- **Pixel PWA.** With Tailscale connected, open the same exact private HTTPS origin and `/api/open.html` in the already paired Chrome profile. Return to the installed app and apply the update when offered. Check the inbox and let required readings and originals arrive. Use the installed inbox or `/#/subscriptions/inbox` for subsequent offline starts. The network launch page is for connected updates.

## Reading depths on all readers

Install the same approved release on both services and refresh the existing paired browser profiles before testing. Earlier versions cannot enforce these switches. Use accepted cached readings or the Guest rehearsal for the following steps. Keep external generation off. A change of depth is never permission to start a provider.

1. On the home PC open **Menu → Application settings → Reading depths**. With no previous choices, confirm **Enable Brief** on and **Enable Understanding** off. On a developed article check the three steps and **Read original** after Brief. The date opens direct Original.
2. Turn Brief off on Laptop Remote. Let changes reach home. Check home and Pixel, then sync Laptop Local. Confirm just Essence and Original. A saved link to a hidden depth should open the cached Essence path. Go Back, then Forward. The hidden depth must stay absent.
3. On Laptop Local enable only Understanding. Check the other readers after the next exchange. A developed item opens at Essence. **More detail** leads directly to Understanding. Use the fictional river example to avoid new work. Enable both to check all four stages. Verify an earlier reading's attribution, supporting passages and position.
4. Disconnect the Pixel and change one switch. Reopen the installed PWA offline. Confirm the saved choice. Change the other switch at home. Reconnect and let all readers synchronise. Active browser checks normally take about 12 seconds and the local laptop can need another library exchange. A local acknowledgement does not guarantee delivery to a sleeping device. Check pending status and perform a second sync.
5. Restore Brief on and Understanding off for everyday reading. Confirm local and paid activation, budget, history settings, pairing and accounting match the earlier notes. No historical processing trial is needed.

## Physical acceptance checklist

These tests remain for the actual devices after approval. Use reversible actions and keep observations private.

- [ ] Compare paired origins, subscriptions including inactive entries and folders, articles, accepted paid/local depths, Supporting passages, bookmarks, archive overlaps, reading depth and per-depth positions. Explain real new deliveries. Confirm appearance, external pause, cap and outstanding reservations before and after. Never release a reservation as part of an update.
- [ ] Open each inbox warm and with the service unreachable. Read full titles and sentences in light/dark, large text and landscape. Look for three or four short headline/Essence pairs on a normal phone screen where lengths permit. A missing result leaves only a headline and publication/date. Partial summaries retain their qualification. Try the specific earlier caption example privately.
- [ ] Slowly scroll and fling repeatedly across several page boundaries. Check for blank gaps, hitching, bar bounce and jumps when a result arrives, sync finishes or an article is inserted. Compare with the prior app under similar battery and screen conditions. Note physical stutter separately from emulator frames. Expand a large group above an open neighbour, then collapse it. The heading should stay visible. In deep Unread, Saved and a grouped Archive search, remove an opened story from the results. Back should keep the next visible story near its measured position with focus. Check again after an offline reload.
- [ ] Use the date, hold and release, Shift+F10, Tab, Enter, Escape and Undo. Try short diagonal touches, normal vertical scrolling, Android edge Back, right Save, left Archive and rapid Undo. Test TalkBack, Windows screen reader, reduced motion and the manual loading setting. Check clear filters, Essence-only results and offline search.
- [ ] Test a short announcement, an article with a cached Brief, a source with limited coverage and a permitted Original. Verify direct Original, attribution, copying, More detail and publisher handoff. Check a cached article after closing the browser in airplane mode. Change different flags on two readers and progress on the phone, reconnect and sync twice. Check identity, fields, progress and no repeated articles.
- [ ] In the Guest rehearsal, use two tabs and the Essence-only filter. Reopen offline to check accepted results and evidence. For a new or reactivated subscription, the initial snapshot counts as history. Confirm that history is off and the first batch has no automatic jobs. Test this policy in the disposable fixture suite without importing a real archive.
- [ ] While an eligible new delivery is processed, check that a foreground request receives priority and that an accepted result arrives in an active remote reader. With home disconnected, verify laptop cached reading and permitted on-demand local inference. The laptop must never start routine background work. Reconcile after reconnect.
- [ ] Only when deliberately opting into a real local trial, choose a small historical window and short budget first. Check the queue after quick navigation, settled reading, a long idle period, pause/resume, a restart and an allowance cutoff. No scan through the archive. Confirm the daily debit survives restart and foreground requests still work. Restore chosen settings, normally 50/25, 30 minutes, history off. Compare real arrivals and throughput after enough completed reviews.

## Recovery

If pairings, data paths, roles, permissions, readings or accounting differ unexpectedly, stop the affected services. Preserve both current directories and unsent browser changes. Do not re-enrol, rescan, clear storage, import an old export or overwrite either database to force a match. Diagnose the discrepancy before reconnecting. For a necessary rollback, use the previous source with separate working copies of the matching stopped pre-upgrade backups. Reconcile later activity on both devices before restoring connectivity. Earlier software cannot enforce this budget, its pause, initial snapshot rules or the new depth switches. Do not run old and new collectors together. See [hybrid recovery](HYBRID_PLAN.md#recovery-and-acceptance) for interrupted transfers and identity conflicts.
