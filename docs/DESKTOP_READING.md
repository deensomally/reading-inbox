# Opening Reading Box and reading beside the inbox

## Scope and plan

The installed reader already has a per-user sign-in supervisor and a hidden Windows launcher. A normal web bookmark can reach a running service or its cached reader. It cannot launch a Windows program on its own. Version 1.0 could wait 45 seconds for two optional dependencies at home and removed the list when an article opened.

1. Keep the existing Windows entry points and single collector. Do the initial private route safety check, then serve the local inbox without waiting for the model or repeated network attempts. Bring up private access separately, preserve intentional stops and let a cached tab reconnect automatically.
2. Reuse the React reader, route, article permissions and existing list state. Use the existing narrow-screen breakpoint. Provide the Original action inside the reader, keep headline depth preferences and leave the phone reading flow intact.
3. Measure private working sets on Windows separately from model allocation. Keep measurements local and avoid inference, installation changes and new background monitors.

## Everyday use

- With the existing sign-in launcher active, bookmark the [local inbox](http://localhost:5173/#/subscriptions/inbox) in the paired browser profile. The installed PWA can reopen cached stories before the service is ready. After a local connection failure it retries after 1, 2, 4, 8 and 16 seconds, then uses the normal polling interval. A fresh profile needs the running service for its first visit.
- **Start Reading Box** on the home desktop starts the supervised reader if necessary and opens the local inbox. The launcher keeps the configured browser and profile. Checking for updates happens in the background. An intentional maintenance pause still requires **Resume**. The explicit update page remains available at the same origin under /api/open.html.
- The Windows Tailscale service manages its own connection. The supervisor reuses the expected private HTTPS route or starts its own temporary Serve session once the reader is ready. It does not change VPN settings, sign in, override a disconnect or wake a sleeping PC. Remote readers still need a reachable, signed-in home PC.
- A health check reads Ollama metadata only. A real local AI request first tries the existing server. On a refused connection, the supervised Windows reader can ask its supervisor to start the standard per-user Ollama executable on loopback. The executable path and arguments are fixed. Only the initial model list is retried, for up to eight seconds. Normal model identity checks still apply. A custom installation should keep its own server running. Stopping the supervisor only stops an Ollama process it started itself.
- Select the headline, then **Original** inside the reader for the permitted publisher text. The date still opens article actions. A restricted or incomplete edition keeps its label and publisher link. Use the headline for the normal depth. Select a different story to replace the article in place. The feed and article scroll separately. Press **Escape** in the article or choose **Back to list**. Narrow windows (up to 51 rem) show one pane at a time.

## One feed on paired readers

On each paired reader, open **Menu → Application settings → Default feed → One feed** and check **Load more articles as I scroll**. Choose it separately on home, laptop Local, laptop Remote and the installed Pixel app. If preparation is already enabled at home, this is the only setup needed. The layout switch leaves time limits, generation permissions and other readers unchanged.

### Catch up without losing your place

Open the chronological One feed inbox to see the latest local library immediately. The tab checks for deliveries about once a minute and for completed Essences about every eight seconds while visible. A hidden tab checks less often and catches up when it returns. A sleeping device or suspended browser can delay these checks. The home collector runs independently.

The floating button counts an arriving article once, even if its Essence is ready. Completed Essences on existing headlines count separately. Selecting it shows the waiting updates. New articles take you to the top. Essence-only changes preserve the visible reading position. Search and other collections use current results. Each tab keeps its own view and reopening starts fresh. No pairing or generation change is needed.

## One feed on the home PC

In the paired local browser with local AI enabled, open **Menu → Essence preparation → Use one feed and start preparation**. This saves the home settings, switches this browser to one list and enables automatic paging. Reopen the usual local inbox bookmark. Keep the PC awake and the home service running for new arrivals, even with the tab closed.

The starting target is 100 eligible unread editions, including existing Essences. Scrolling towards the end requests up to 25 more. New deliveries and revisions take priority over older articles. In limited mode, the daily allowance and older-article schedule still apply. Source restrictions and verification apply in both modes. Titles remain readable when an Essence is missing. The target is independent of how many rows are rendered at once.

Use **Application settings → Default feed** to switch layouts independently of generation. Use **Essence preparation** to pause or change the limits. Use **Search and filter → Prepare** for manual batches in One feed.

### Continuous preparation on home

In **Menu → Essence preparation**, enable **Keep the latest 100 ready with no daily limit** and choose **Save preparation**. Confirm **No daily limit**. Keep automatic preparation running. This is independent of the scrolling buffer and the older-article schedule. The home service checks the newest 100 active inbox editions even after the browser closes. It skips archived stories and includes opened stories. The saved minute limit returns if you disable this option. Pause remains available.

Check **Latest inbox** via **Refresh availability**. Ready counts generated Essences. The unverified count includes drafts where Qwen could not confirm a claim or citation. These can contain errors. The service asks for a new paraphrase if the first draft is malformed or copied. For oversized sources it can use selected passages and retain their original references. Read Original to check the context. The upgrade retires old extract previews and retries previous verification failures without replacing valid readings. Brief and Understanding keep their existing checks. Missing, restricted or unsuitable text can leave a headline without a reading. The PC must stay awake and signed in. The laptop stays on demand.

### Why an Essence may be unverified

A selected passage may be irrelevant even when the sentence is correct. The home service can try one better set of references for the same wording. It checks numbers and attribution before accepting links. An adverse claim verdict cannot be cleared by switching references. Continuous preparation requires both the original review and a separate check of dates, quantities, attribution and qualifications before showing an unflagged preview. A limited source, a simplified draft or an inconclusive check can leave a warning. This is a local consistency check against the edition, not an independent fact check.

New warnings carry concise reasons. Read them inside the reader or hover over the warning on desktop. A legacy warning may have no recorded reason. Temporary descriptions are evaluated before disposal. Their original text and passage references are not persisted. Existing valid caches, including prior warnings, remain usable during review. No backfill, paid fallback or new model is required.

### Implementation and validation plan

1. Reuse the React inbox, browser preferences and existing local Qwen scheduler. Keep the combined action behind an explicit choice on home. Save with the existing settings conflict check before changing the layout. No new service or storage schema is needed.
2. Keep stale Essence-only list history from hiding headlines. Keep cached readings and manual controls accessible. Check that the bookmark renders before inference and retains the preference across reloads.
3. Reuse the existing browser preference on paired readers. Test separate laptop and phone views, persistence across reloads and offline reading. Check that choosing a layout cannot start a new scheduler or change home settings.
4. Test with a fictional home library and a delayed model. Verify a mixed list, results arriving in place, retained limits and pause, and switching back. Run the existing laptop and narrow-screen checks. Real throughput depends on the home hardware and article lengths.

## Optional RAM check

From the installed application directory, use the same Windows account and approved shell as the launcher. The first command shows the current private working sets. The second requests one sample period on the next normal sign-in. Run the first command again after that minute to see the result.

```powershell
.\tools\ReadingBox-Startup.ps1 -Action Memory
.\tools\ReadingBox-Startup.ps1 -Action MeasureNextLogon
```

Sampling begins after the sign-in launcher starts the supervisor. It runs about every two seconds for a minute. It can miss earlier boot activity and short spikes. The combined figure is the highest simultaneous sample. Individual peaks can occur at different times. The launcher keeps only the most recent start time, sample count and peaks in last-memory.json in its private startup directory. It adds no scheduled task or login item.

Private working sets exclude shared pages, graphics memory and separate browser and Node processes. Use `ollama ps` to check for a loaded model. Reading Box requests a five-minute keep-alive after inference. These checks do not load a model.

## Upgrade boundary

Review and install this as a host update using the [coordinated Windows procedure](RELEASE_1_WINDOWS.md). For a registered 1.0 installation, record the current configuration, pause and back up both hosts, then retire the old registration with **Remove** from its own folder before registering the replacement. Keep the old application and retired registration. Reuse the exact existing data location, role, browser and private origin. Preserve the old reader update journal with the previous host. The original 1.0 reader-only update pin applies only to that host. There is no database migration, new package, automatic rollout or remote command endpoint in this change.

## Risks and checks

- Simulate a late network, absent Ollama, conflicting route, duplicate launch and a collector crash with disposable data. Check that the supervisor never starts generation or resets an existing network route.
- Exercise split and single panes in the production build with fictional feeds. Check keyboard focus, paging, search, switching stories, retained scroll positions, excerpts, offline reopening and resize.
- Test the memory calculations with fixture counters. Windows sign-in, device memory and the physical paired browser require a check on the target machine.
