# One home PC, two private readers

## Design and validation plan

The existing Windows PC owns the feeds, SQLite file, paid ledger and loopback Ollama instance. The laptop needs only a browser and Tailscale. Use Tailscale Serve for HTTPS inside the tailnet. A public tunnel, a LAN listener, another collector or a copied SQLite file would widen access or split the history. A hosted sync service would introduce another operator and a second copy of private state.

1. Keep both servers on loopback. Accept one configured Serve hostname and user identity in local Qwen mode only. Retain application-level browser proof and independent revocation. Check that bad hosts, cross-origin requests, remote administration and unauthenticated traffic fail.
2. Add a small authenticated reading-state exchange to the existing collector. Keep offline updates durable, bootstrap the old profile once, merge fields independently, and retain local position information. Test interruption, overlapping edits, repeat delivery, profile isolation and archive Undo.
3. Exercise the reader in two isolated profiles with synthetic provider replies. Test pairing, offline use, reconnection and cached depths. Verify Windows and Android regressions in CI. Real Tailscale and physical PC checks belong to the subsequent Windows deployment.

## Windows setup after review

Keep the home reader at `http://localhost:5173/api/open.html` in the existing Brave profile. The laptop will use the same private HTTPS address both at home and away. **Do not install Reading Box, Node, a collector, Ollama or a model on the laptop.** It will store its own browser cache of permitted articles, readings and pending changes for offline use. Treat both PCs as trusted personal devices. Use disk encryption and lock the screens.

### 1. Prepare private connectivity

1. Install [Tailscale for Windows](https://tailscale.com/download/windows) on both machines. Sign both into your own tailnet with the same user account, protected by MFA. Use an ordinary user-owned laptop. Tagged clients lack the user identity this reader requires.
2. Enable MagicDNS and [HTTPS certificates](https://tailscale.com/kb/1153/enabling-https) for the tailnet. Certificate transparency logs can reveal the machine and tailnet DNS names. Pick a non-sensitive machine name first. This does not make the reader public.
3. Restrict access in Tailscale to the laptop and home PC on **TCP 443**. Check existing grants, especially broad defaults. Grants are additive. Do not share the machine with other users. Keep Ollama loopback-only with cloud features disabled. Never forward ports, enable Funnel, open a firewall port or serve the feed or Ollama ports.
4. In PowerShell on the home PC, inspect the existing Tailscale configuration before assigning the root of HTTPS port 443. If it is already used, leave the existing service alone. This setup requires the dedicated root of that HTTPS origin, including for browser storage and its service worker.

   ```powershell
   tailscale status
   tailscale serve status
   tailscale funnel status
   ```

### 2. Upgrade the existing home PC first

1. While the old reader is available, make a private library JSON export as an additional safeguard for browser reading state. Close reader tabs. Stop the existing collector. Copy and verify a fresh backup of the **complete service data directory**, including SQLite sidecars and settings. Keep older backups and the PR #16 folder. Service files and JSON exports do not reproduce the full browser profile. Keep that profile intact.
2. Extract the approved source to a new folder. Open PowerShell there with Node 24. Keep any existing `READING_BOX_DATA_DIR`, feed port and profile settings. Do not point the service at a new database. The default is `%LOCALAPPDATA%\Reading Box\feeds`. Run only one collector.
3. Set the private address and identity from the signed-in home PC. Check the two values locally against Tailscale. Use the actual login name, not the Windows display name. These settings are for this PowerShell session. Repeat them on each private launch.

   ```powershell
   npm.cmd ci
   if ($LASTEXITCODE -ne 0) { throw "Check the dependency installation." }
   $status = tailscale status --json | ConvertFrom-Json
   $env:READING_BOX_TAILNET_HOST = $status.Self.DNSName.TrimEnd('.').ToLowerInvariant()
   $env:READING_BOX_TAILNET_LOGIN = $status.User.($status.Self.UserID.ToString()).LoginName
   if (-not $env:READING_BOX_TAILNET_HOST -or -not $env:READING_BOX_TAILNET_LOGIN) { throw "Check your Tailscale identity before continuing." }
   $env:READING_BOX_TAILNET_HOST
   $env:READING_BOX_TAILNET_LOGIN
   $env:READING_BOX_READER_PORT = '5173'
   $env:READING_BOX_AI_CAP_CENTS = '25'
   Remove-Item Env:OPENAI_API_KEY, Env:GEMINI_API_KEY -ErrorAction SilentlyContinue
   npm.cmd run reading-box:qwen
   ```

   If either value is missing, stop and fill it in from your Tailscale account before launch. The host looks like `desktop.example-tailnet.ts.net`, without a protocol, port or slash. The login must exactly match the Serve identity. The settings stay on the server. Leave external generation paused and keep the [pinned local Ollama setup](LOCAL_QWEN.md) running as before. The Qwen switch and delivery cutoff are shared. No need to reactivate or backfill.

4. In your existing Brave profile on the PC open [the original local address](http://localhost:5173/api/open.html). Accept the reader update from the inbox if offered. Under **Manage subscriptions**, choose **Check for deliveries** and wait for **Private devices** to show a successful sync. Verify your subscriptions, saved and archived articles and an existing reading. **Do this before using the laptop** so that existing browser-only state reaches the PC database first. If pairing expired, use `npm.cmd run feeds -- pair` in a second PowerShell window in the new project folder and reconnect the same profile.

### 3. Connect the laptop

1. On the PC, in another PowerShell window, start [Tailscale Serve](https://tailscale.com/kb/1312/serve) in the foreground. Confirm the printed URL is HTTPS, matches your configured hostname and says it is available within your tailnet. Leave this window open.

   ```powershell
   tailscale serve --https=443 http://127.0.0.1:5173
   ```

2. In a separate PowerShell window on the **home PC**, in the same new project folder, with the same private data directory and feed port if customised, run the following. Use the same profile as the PC, normally the unnamed default. A new named profile would have a different library.

   ```powershell
   npm.cmd run feeds -- pair-laptop
   ```

3. On the laptop open `https://YOUR-PC.YOUR-TAILNET.ts.net/api/open.html` using the exact Serve name. Verify HTTPS without any certificate warning. Choose **Connect browser** and enter the private one-time code within five minutes. Do not send codes through chat. Bookmark the same address for travel. For offline reopening after the first load, use the installed PWA or its inbox at `https://YOUR-PC.YOUR-TAILNET.ts.net/#/subscriptions/inbox`. The launch page under `/api/` is a network entry point.
4. Allow the first full collection to finish. Later checks are incremental. Both readers use the PC's subscriptions and retained editions. A permitted cached depth is served by the PC when opened and kept for offline reading in that browser. Open the readings you need before disconnecting. A missing depth can ask the home Qwen instance for a new reading under the existing rules.
5. The PC must be awake, online and running Reading Box, Tailscale and Serve for remote access. The PC browser can be closed. Leave Ollama running for new local readings. Check power settings and Tailscale key expiry before travel. When disconnected, each reader keeps permitted offline material and pending changes. New deliveries, rights changes and other-device edits need reconnection.

## Stop and revoke

- Press **Ctrl+C** in the Serve terminal first. Confirm with `tailscale serve status`. This leaves the local reader and collector running. Stop the reader separately with **Ctrl+C**. Check the Serve status before using port 5173 for another application. To return to local-only mode, restart the same version in a fresh shell without the two tailnet variables. The private listener is never required at startup for ordinary local mode.
- On a lost laptop, remove the device from Tailscale immediately. On the home PC run `npm.cmd run feeds -- browsers` to list the paired browser IDs, origins and expiry times. Compare the ID against **Manage subscriptions → Private devices** on the PC. Run `npm.cmd run feeds -- revoke-browser DEVICE-ID` for the lost browser. Keep the local PC's ID. Use `npm.cmd run feeds -- revoke-browsers` only to revoke all browsers on this profile. A replacement pairing no longer revokes existing devices. Pairings expire after 30 days. Reconnect in the same profile with a new code.
- Revocation stops subsequent service access, including existing tokens. It cannot remotely erase downloaded material. Protect the laptop and backups accordingly. For deliberate removal, finish syncing first and remove only the laptop site's data after confirming the PC state.

## What stays in sync

- Both browsers access the same authenticated feed profile and SQLite cache. Only the home service fetches feeds and publisher originals, checks permissions and runs the pinned model. The same opt-in, delivery cutoff, cache keys, processing limits and review checks apply on either browser. A second pairing does not start a historical batch. Publisher handoffs still open the publisher in the user's own browser.
- On first successful collection the existing browser contributes its non-default and previously edited state. A fresh profile contributes no default clears. Reading edits are queued transactionally with their local writes, including archive batches and Undo. Queued edits normally start syncing within 1.5 seconds while visible. The other visible reader checks state every 12 seconds and deliveries every minute. Focus, reconnect and **Check for deliveries** also collect. A closed or sleeping browser catches up next time. Before changing devices, let pending edits finish or check manually.
- **Saved** and **Archived** change independently. False is an explicit removal. Opening, publisher handoff and deepest stage reached only advance. Stored last stage follows the latest progress edit. Headlines still follow the adaptive path and the book shortcut opens Original. Undo belongs to the initiating device and skips an archive decision superseded elsewhere.
- The last scroll position is shared separately for each depth. On the next opening of that depth in the same edition the reader uses the received fraction of the scroll range. Older positions use pixel offsets. Text wrapping, images and font sizes make cross-screen positions approximate. Updates never scroll an open article. The exact previous local offset stays available until a local scroll. Appearance, list navigation, search filters, browser keys and demo state remain device-specific.
- Each field has a logical counter. A later edit made after receiving an earlier one wins, even with clock skew. Disconnected changes to the same field resolve by higher field counter, then device timestamp, then a stable operation ID. Clocks should be set automatically. Edits to different fields survive. SQLite retains the current value per field and an incremental sequence. Retried requests do not toggle a flag or dispatch a model. This is eventual sync, not simultaneous editing or a replacement for backups.
- Reading updates carry service article IDs, flags, stages, position and version data only. Article bodies and summary prose go through the existing, separately checked delivery and cache routes. After a library restore, unmatched edits wait locally outside the active batch. When the collector rediscovers the same portable article, delivery queues its original operations against the new service ID. Only an explicit acknowledgement of that operation for the same article can clear it. A resolved conflict returns the winning value. Offline devices learn about changed editions and withdrawals on reconnect.
- A reading cursor includes a random checkpoint identifier specific to that service history and profile. The last 512 issued checkpoints per profile are retained. The service checks the identifier and sequence **before** accepting uploads. If an older backup has replaced the stream, a checkpoint has expired, or an older browser cursor lacks an identifier, the reader replays the current reading fields from zero. It resets sequence comparisons across all pages and keeps pending edits, positions and local records. Normal restarts preserve the checkpoint. This cannot reconstruct changes lost from a backup if no device retains them.

## Acceptance before travel

1. On the home PC verify the unchanged default profile, pairing, subscription count, retained originals, a saved-and-archived item, cached summaries and the existing ledger including the outstanding reservation. No paid activation is needed.
2. Connect the laptop, compare the subscription list and reopen a known cached reading with supporting passages. Confirm both browsers remain paired after restarting the service. Check a saved flag in one browser and an archive action in the other. Verify both survive, then Undo the batch on its originating device.
3. Scroll midway through a retained Original. Wait for sync and reopen Original on the other machine. Confirm progress and an approximate resume point. Reopen a cached reading offline. Change a bookmark offline, reconnect, check deliveries on both and confirm the change.
4. Test from the laptop on a different network with Tailscale on. Then disconnect Tailscale. Fresh API operations should fail while downloaded content can still open. Check that the Serve status reports private HTTPS only. The collector, database directory and Ollama must never be separate proxy targets.

The automated tests simulate Serve's HTTPS hostname and identity headers. They cannot validate a real tailnet's grants, certificates, power settings or the owner's physical Windows machines. [Serve and identity headers](https://tailscale.com/kb/1312/serve) · [Serve CLI](https://tailscale.com/kb/1242/tailscale-serve) · [Network access controls](https://tailscale.com/kb/1018/acls)
