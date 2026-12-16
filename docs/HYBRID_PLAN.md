# Hybrid library · deployment handover

**Upgrading already paired installations** · Start with the [Milestone 10 upgrade checklist](READING_FIRST_WINDOWS.md). Keep existing roles, addresses and pairings. Skip new-device enrolment, new model timing and shortcut creation when upgrading.

This review builds on [PR #17](https://github.com/deensomally/reading-inbox/pull/17). Deploy **only after owner approval** using the same approved hybrid commit on both computers. Use a temporary installation with fictional data for the first end-to-end rehearsal. The existing single-reader and [remote browser](PRIVATE_DEVICES.md) modes remain available.

| Device          | Daily address                                                  | Responsibility                                                                                |
| --------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Home Windows PC | `http://localhost:5173` in the existing Brave profile          | Primary library, background feeds, recovery, Essence, on-demand Qwen and private HTTPS        |
| Windows laptop  | **Local Reading Box** at `http://localhost:5173` on the laptop | Independent database, manual refresh and on-demand local Qwen. Initiates private two-way sync |
| Laptop via home | **Remote Reading Box** on the home HTTPS name                  | Direct browser access to home. Uses home Qwen                                                 |
| Pixel           | Same private HTTPS address, independent browser key            | Cached reading and queued reading edits offline. New readings and collection require home     |

## Both Windows-local sessions

1. Confirm the approved source SHA and use a separate application directory. Keep the previous installation and all backups. Use Node 24, Windows PowerShell and the usual Windows account. Keep credentials and private data outside the checkout. Never put a live SQLite directory on OneDrive, a shared drive or a file-sync tool.
2. Before running the new app, verify the existing model. With Ollama already running, in the new source directory run the following. The metadata check requires no dependencies.

   ```powershell
   node .\tools\check-reading-box-qwen.mjs
   if ($LASTEXITCODE -ne 0) { throw "Stop and report a model mismatch." }
   Get-NetTCPConnection -State Listen -LocalPort 11434 | Select-Object LocalAddress
   ```

   Expect the [exact reviewed tag and full digest](LOCAL_QWEN.md#reviewed-model-and-settings), local `qwen35`, Q4_K_M and capacity for 16,384 tokens. A generic tag or different digest is insufficient. Stop and report an absent build, alias or mismatch. Do **not** pull, replace or rename anything. Confirm Ollama cloud features are disabled and every listener is loopback. Never proxy port 11434 or the collector port. No paid settings or API keys are needed.

3. Install dependencies in the approved folder with `npm.cmd ci` and run `npm.cmd audit`. Keep the home installation cap at 25 cents and external generation paused. Use only the local launch below. These scripts run in the foreground. Leave the service terminals open. If local PowerShell policy disallows scripts, review the scripts and run equivalent commands under the existing policy.
4. In each **additional** PowerShell window use the same application folder, data directory, profile and custom feed port as that PC's service. Set any existing `READING_BOX_DATA_DIR`, `READING_BOX_PROFILE` or `READING_BOX_PORT` overrides explicitly. Defaults are `%LOCALAPPDATA%\Reading Box\feeds`, profile `local` and port 4318. Use separate directories on the two devices. The browser origin on both local installations stays exactly `http://localhost:5173`.

## Home PC first

1. Use the original browser and the existing reader to export a private library JSON and OPML safeguard. Record the active and inactive feed counts, a saved-and-archived item, reading depth and positions, cached readings, paid pause, usage and outstanding reservation locally. Close reader tabs. Stop the existing collector. **Verify a fresh copy of the entire stopped service directory**, including settings and any SQLite sidecars, against the original by relative path, length and SHA-256. Keep it outside both app folders. Never delete browser storage. Service backups do not replace browser profiles.
2. Follow [private HTTPS preparation](PRIVATE_DEVICES.md#1-prepare-private-connectivity). Sign in to your tailnet on all three devices with the owner identity and MFA. Allow only the intended laptop and Pixel to reach home TCP 443. Restrict broad existing grants. Use a dedicated HTTPS origin with MagicDNS. Check Serve and Funnel status first. No public ports, Funnel, router forwarding or direct LAN listeners.
3. On home, confirm the original data directory, then run the following. Verify the machine DNS name and exact owner login locally. Keep the host name for the laptop and Pixel.

   ```powershell
   $status = tailscale status --json | ConvertFrom-Json
   $homeName = $status.Self.DNSName.TrimEnd('.').ToLowerInvariant()
   $login = $status.User.($status.Self.UserID.ToString()).LoginName
   $homeName
   $login
   .\tools\Hybrid-Reader.ps1 -Role home -HomeHost $homeName -Login $login
   ```

4. Open `http://localhost:5173/api/open.html` in the original Brave profile. Accept an offered app update at the inbox. If pairing has expired, generate a fresh local code with `npm.cmd run feeds -- pair`. Select **Manage subscriptions → Check for deliveries** and wait until **Private devices** reports that changes are synced. Verify the recorded counts, readings and flags before permitting a second installation to join. Existing local Qwen activation remains in place.
5. In another terminal start Serve and leave it running. Confirm private HTTPS only. If 443 is already allocated, stop the setup without changing the unrelated service.

   ```powershell
   tailscale serve --https=443 http://127.0.0.1:5173
   ```

6. When the laptop service is ready, issue a five-minute single-use **installation** code on home with `npm.cmd run feeds -- hybrid-offer`. Transfer privately to the laptop prompt. Do not paste into chat, a command line or a report.

## Windows laptop

1. Confirm the home hostname. Use a fresh, private laptop service directory and the same reader port. If the default directory already has a library, stop and preserve it. Select a new empty directory in each laptop terminal. Never copy the home database or import the home OPML as a seed. In a fresh terminal run the following, substituting the exact private name.

   ```powershell
   $homeName = 'your-pc.your-tailnet.ts.net'
   .\tools\Hybrid-Reader.ps1 -Role laptop -HomeHost $homeName
   ```

2. In another laptop terminal, run `npm.cmd run feeds -- hybrid-join`. Enter the home installation code at the private prompt. Use `npm.cmd run feeds -- hybrid-status` until paired, no issue, no pending items, sync finished and the last exchange time populated. Leave both services running for the initial paged transfer. A failed transfer retries without clearing local state.
3. Run `npm.cmd run feeds -- pair` **on the laptop**. Open `http://localhost:5173/api/open.html` on the laptop, choose **Connect browser** and enter this new browser code. Check deliveries. Confirm subscriptions, folder paths, archived articles, originals, earlier readings and supporting references. Allow the first browser collection and service worker install to finish.
4. In **Menu → AI settings** opt into local Qwen separately on the laptop after compatibility checks. Laptop generation is on demand. Opening the remote bookmark uses the home settings. **Sync with home** flushes browser edits, contacts home and collects again. During an outage use the local bookmark. If the laptop has internet, refresh a public feed manually. With no internet the local service supports search, retained articles and eligible on-demand reading. If the service itself stops, only material already cached by the browser remains available.
5. For the second bookmark, issue `npm.cmd run feeds -- pair-laptop` **on home**. Open `https://your-pc.your-tailnet.ts.net/api/open.html` on the laptop. Verify HTTPS, then connect the browser using this remote code. Create two desktop shortcuts in the Windows account whose default browser has the paired profile.

   ```powershell
   .\tools\Laptop-Shortcuts.ps1 -HomeHost 'your-pc.your-tailnet.ts.net'
   ```

   The shortcuts open the two inboxes in the default browser. They do not start servers. Existing shortcuts are left intact. Browser installations on different origins have separate caches. Let reading changes sync before switching.

### Time this laptop independently

After approval, with the laptop reader idle and no other inference in progress, run `npm.cmd run qwen:timing` from the reviewed folder. This optional **local inference** test checks the pin first, then uses only a fictional article and the normal generation, shortening and source review code. It does not open the library or populate the cache. Record Ollama version, laptop hardware, power mode and the JSON lines locally. They include initial residency, wall time in milliseconds, accepted or failed outcome, model load, input/output tokens and evaluation times for each call.

Use an unloaded first Essence and resident repeat to compare cold and warm operation. If already loaded, label the run warm and wait for normal idle eviction before a cold check. Never unload a model in active use. Confirm Brief and Understanding separately. Metadata checks and hosted mock timings cannot establish laptop speed.

## Pixel

1. With Tailscale connected, use regular Chrome on the Pixel. Generate a **new** `npm.cmd run feeds -- pair-laptop` code on home. The command issues an origin-bound browser invitation usable by the phone, independently of the laptop. Never reuse a service or browser code.
2. Open the exact private HTTPS `/api/open.html` on the phone, check the certificate, connect and wait for deliveries. Choose **Install app** or add the inbox to the home screen. Open the articles and readings needed on the trip. Bookmark the inbox at `/#/subscriptions/inbox` on the private origin. The API launch page requires a network.
3. Test in airplane mode by reopening the installed inbox, a cached Brief and Supporting passages. Change Saved, archive another item and advance a reading. Reconnect Tailscale, check deliveries, then sync the laptop and check the same states on all devices. No Qwen installation is needed on the Pixel. It learns about withdrawals on reconnect. Chrome storage eviction or clearing site data can remove unsent edits and offline copies.

## Recovery and acceptance

- Schedule a disposable rehearsal before touching the real library. Try a service restart midway through seed and again after a disconnected edit. Confirm the same article, folder and reading counts after two further syncs. Check offline laptop generation, a manual refresh, a simultaneous bookmark and archive change, progress at different screen sizes and duplicate subscription discovery. Verify that home background work continues with both browsers closed. Check the unchanged paid ledger and reservation locally. Test the Pixel and the remote shortcut using mobile data.
- **Stop** with Ctrl+C in the Serve window first. Verify `tailscale serve status` before reusing the port. Then stop each reader with Ctrl+C. Use the same launch scripts after a restart. The home PC must be awake for ordinary scheduled work. Laptop-to-home sync retries every 20 seconds while running. Reading edits still in a browser reach the local service only while the browser is active.
- **Recover** a dropped connection with `npm.cmd run feeds -- hybrid-sync` on the laptop. Inspect `hybrid-status`. For a suspected incomplete replica, back up both installations and use `hybrid-rescan` on the idle laptop to replay the home snapshot without erasing queued work. If the home history moved backwards, an identity conflicts, or a database was restored, stop and reconcile both backups before retrying. A rescan is not a database restore. Never transplant signing keys. Rollback to older code requires working copies of the matching pre-upgrade backups and loses later changes unless reconciled first.
- **Revoke** a lost device in Tailscale. On home, list `npm.cmd run feeds -- browsers` and remove only the corresponding ID with `npm.cmd run feeds -- revoke-browser DEVICE-ID`. A lost laptop additionally requires `npm.cmd run feeds -- hybrid-revoke` on home. Service pairing expires after 90 days and browser pairing after 30 days. Renew in place with fresh codes. Revocation cannot erase disconnected storage. Use device encryption and screen locks.

[Implementation, conflicts and optional hosting](HYBRID_ARCHITECTURE.md)
