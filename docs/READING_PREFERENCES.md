# Reading preferences

In your paired subscriptions reader, go to **Menu → Application settings → Reading depths**. Choose what you want to read. Each switch saves immediately. **Brief starts on. Understanding starts off.** A new installation also starts with generation off. The two switches never authorise a provider or change what is prepared in the background.

| Brief | Understanding | Opening a substantial article | Next choices                                              |
| ----- | ------------- | ----------------------------- | --------------------------------------------------------- |
| On    | Off           | Brief                         | Return to Essence or read Original                        |
| Off   | Off           | Essence                       | Read Original                                             |
| Off   | On            | Essence                       | Ask for Understanding directly, or read Original          |
| On    | On            | Brief                         | Ask for Understanding, return to Essence or read Original |

A short announcement can open at Essence in any configuration. **More detail** can request the next enabled depth, including a depth beyond the recommendation, where supporting evidence permits. Every request starts from the same permitted edition. Understanding never needs a Brief. Limited evidence can lead to a shorter path, an attributed passage or a publisher handoff. The article date still opens the actions including direct Original.

The [article reader](READER_CLARITY.md) groups the available controls on the left. When this edition cannot support any summary, open its permitted text or publisher link directly. A short preview tells us little about the length of the full article. Keep previously accepted, still valid readings accessible through cache-only links. Offline status, preparation in progress and temporary errors leave the source assessment intact.

[See the four paths](reading-first/README.md#reading-depths) · [Try the fictional reader](READING_FIRST.md#try-the-reader) · [Windows and Pixel acceptance](READING_FIRST_WINDOWS.md#physical-acceptance-checklist)

## What happens to a hidden reading?

- Switching off a depth hides it from the normal controls and earlier-reading links. It leaves the valid answer, original attribution, review advisory, supporting references, per-depth positions, history and accounting in place.
- A bookmark, browser history entry or active reader pointing at a hidden depth returns to Essence using a cache-only request. A miss offers an explicit action. Switching a depth back on never starts generation on its own.
- An enabled, accepted reading for the same permitted edition can reopen from the service or its local browser cache. A short article may list an earlier reading under **Previously cached depths**. Offline access requires the edition and answer to have reached that browser. The service and delivery checks still invalidate content on replacement, withdrawal and loss of permission.
- The fictional demo keeps its authored four stages. The separate publisher-passage reader continues to work without a generation setting.

## How the choices travel

The two choices belong to a personal library. A browser keeps them in the paired IndexedDB database. Its service stores them per owner in SQLite. A missing record uses the defaults. A previously visited stage, accepted cache or enabled provider is never interpreted as an explicit preference. No browser database reset, re-pairing or cache rebuild is necessary.

The paired browser exchanges only two switches and their independent edit counters at `POST /api/reading-depths`. It saves local edits first and shows **Waiting to sync** until its service acknowledges them. Active readers check at startup, on changes, focus, visibility and reconnection, and roughly every 12 seconds while visible (four seconds with a pending edit). Other tabs share the same database. The remote laptop browser and Pixel PWA use the home service. The local laptop reader uses its own service.

Home and laptop exchange the same choices in their existing signed sync handshake even with no article changes. A changed preference on the local laptop requests an exchange. The normal laptop cycle is about 20 seconds. Its connected work claim also checks the current choice before starting a deeper reading. A lost reply can be reconciled without granting a different claim. A disconnected laptop uses its last known choices. A browser acknowledgement confirms its own service, so another offline device may still be behind. Hidden or sleeping readers catch up when active.

A change increments only that depth’s counter. The higher counter wins, even when device clocks disagree. Different switches merge independently. An equal-counter disagreement resolves to off. Repeated, delayed and replayed exchanges cannot roll back a newer value. A later deliberate edit after convergence takes priority. This ordering favours a greater number of edits over wall time during a partition.

## Enforcement and recovery

- The reader builds navigation from the enabled depths. It checks the current local choice before dispatch, including after authentication and renewal. A delayed original check, Back or an old deep link cannot resume a disabled request. Preferences have their own record, outside per-article state.
- The authenticated service checks the choice and its edit counter for new clients. It checks the actual choice even for older clients. Work keeps the original enabled interval through source checks, dispatch, review and retry. A committed change cancels matching in-flight work where supported and blocks follow-up dispatches and publication from that interval. Re-enabling does not revive it. An already dispatched operation can have consumed resources. Receipts and uncertain reservations keep their existing protections.
- Only Essence has automatic work. The background preparation switches, installed model, hardware settings, provider activation, API credentials, pairing keys, billing and usage records remain separate on each installation. No preference synchronisation can activate AI.
- Upgrade both services and refresh all paired readers before relying on a shared choice. Earlier releases cannot enforce preferences they do not understand. If the service is unavailable, keep the same profile and reconnect. Do not clear site data or transfer a service directory.

## How to verify

Use the [test guide](READING_FIRST_CHECKS.md) and the [physical checklist](READING_FIRST_WINDOWS.md). The fixtures exercise the actual service and browser code with synthetic responses, including an earlier personal-beta cache. They make no quality, hardware throughput or physical-device claim.
