# Opening Reading Box and reading beside the inbox

## Scope and plan

The installed reader already has a per-user sign-in supervisor and a hidden Windows launcher. A normal web bookmark can reach a running service or its cached reader. It cannot launch a Windows program on its own. Version 1.0 could wait 45 seconds for two optional dependencies at home and removed the list when an article opened.

1. Keep the existing Windows entry points and single collector. Do the initial private route safety check, then serve the local inbox without waiting for the model or repeated network attempts. Bring up private access separately, preserve intentional stops and let a cached tab reconnect automatically.
2. Reuse the React reader, route, article permissions and existing list state. Use the existing narrow-screen breakpoint. Provide a direct Original action on desktop, keep headline depth preferences and leave the phone reading flow intact.
3. Measure private working sets on Windows separately from model allocation. Keep measurements local and avoid inference, installation changes and new background monitors.

## Everyday use

- With the existing sign-in launcher active, bookmark the [local inbox](http://localhost:5173/#/subscriptions/inbox) in the paired browser profile. The installed PWA can reopen cached stories before the service is ready. After a local connection failure it retries after 1, 2, 4, 8 and 16 seconds, then uses the normal polling interval. A fresh profile needs the running service for its first visit.
- **Start Reading Box** on the home desktop starts the supervised reader if necessary and opens the local inbox. The launcher keeps the configured browser and profile. Checking for updates happens in the background. An intentional maintenance pause still requires **Resume**. The explicit update page remains available at the same origin under /api/open.html.
- The Windows Tailscale service manages its own connection. The supervisor reuses the expected private HTTPS route or starts its own temporary Serve session once the reader is ready. It does not change VPN settings, sign in, override a disconnect or wake a sleeping PC. Remote readers still need a reachable, signed-in home PC.
- A health check reads Ollama metadata only. A real local AI request first tries the existing server. On a refused connection, the supervised Windows reader can ask its supervisor to start the standard per-user Ollama executable on loopback. The executable path and arguments are fixed. Only the initial model list is retried, for up to eight seconds. Normal model identity checks still apply. A custom installation should keep its own server running. Stopping the supervisor only stops an Ollama process it started itself.
- Use **Original** beside a date for the permitted publisher text. A restricted or incomplete edition keeps its label and publisher link. Use the headline for the normal depth. Select a different story to replace the article in place. The feed and article scroll separately. Press **Escape** in the article or choose **Back to list**. Narrow windows (up to 51 rem) show one pane at a time.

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
