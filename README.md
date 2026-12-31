# Reading Box

### Home recovery and live updates

With continuous preparation enabled, the home service can recover a missing preview from an exact publisher feed match, an authorised page or a permitted feed description before checking email. [Recovery rules and limits](docs/HOME_ESSENCE_RECOVERY.md). In One feed, use the update button to see new articles followed by newly completed Essences. **Back to reading** restores your place. Opening a fresh session restores chronological order.

### Use a labelled Gmail newsletter

The Windows home reader can fill a missing Essence from a matching newsletter in the existing Gmail **Reading Box** label. [Connect or disconnect Gmail](docs/GMAIL.md). Off by default. Review the mailbox-wide read permission before connecting.

[Automatically add public Substack feeds from new Gmail deliveries](docs/GMAIL.md#optional-automatic-substack-subscriptions). Separate home-only opt-in for headers outside the label.

### Recover a missing Essence

The [home recovery guide](docs/HOME_ESSENCE_RECOVERY.md) covers scoped public feed descriptions, the Windows paste tool, reporting, privacy, tests and rollback. Use **Open original** to read the matching article in Brave, then review and save a checked local Essence. The feed distinguishes pasted material and short descriptions from readings with stored passages.

### Continuous home preparation

In Menu → Essence preparation select **Keep the latest 100 ready with no daily limit** and save. Keep local Qwen enabled and the PC awake and signed in. The existing service works with all tabs closed. Pause stops automatic work. Untick to restore the saved allowance. The latest 100 use publication date or receipt date, include opened articles and exclude archived articles and inactive subscriptions. Fresh deliveries and older scrolling requests retain their separate controls. Large batches can increase processor use and power consumption.

The home scheduler selects from the existing delivery jobs before other automatic work. It reuses the per-edition cache and lease, recovers old failures once and backs off on temporary outages. A source review can flag a generated Essence as unverified. It cannot veto a usable draft in this mode. A simpler generation request handles invalid drafts, with selected passages for oversized sources. Previously saved extract previews retire on upgrade. No external processing or change to laptop scheduling. Restricted or unusable sources can leave gaps. Check coverage with Refresh availability or `npm run essence:report`. Test with `npm run test:unit -- tests/preparation.test.ts` and the paired-reader checks.

A private, local-first reading PWA for Android and Windows. Version 1.0 brings your prepared readings together. Your Windows PCs keep independent libraries in sync. The paired Pixel can reopen retained readings offline.

**[Everyday use and recovery](docs/RELEASE_1.md#everyday-reading) · [Compatible reader-only updates](docs/FRONTEND_UPDATES.md) · [Coordinated Windows and Pixel upgrade](docs/RELEASE_1_WINDOWS.md)**

The [desktop reader and Windows startup guide](docs/DESKTOP_READING.md) covers the one-click launcher, background services and an optional RAM check at sign-in. This update includes changes to the host. The 1.0 reader-only updater cannot install it.

The [Windows startup installer](docs/RELEASE_1_WINDOWS.md#choose-the-windows-startup-host) supports Windows PowerShell 5.1 and the stable Microsoft-signed PowerShell 7 installation under normal account policy.

On the paired home PC, choose [**Menu → Essence preparation → Use one feed and start preparation**](docs/DESKTOP_READING.md#one-feed-on-the-home-pc) once. Bookmark the local inbox. It opens with the latest headlines and Essences, groups later arrivals under one floating button and loads more as you scroll. Open a headline to reach Original inside the reader. New arrivals get priority. The reading buffer targets 100 eligible unread articles and adds up to 25 at a time within your existing time limits. Continuous mode has no daily limit.

For the same list on the laptop and Pixel, choose [**Application settings → Default feed → One feed**](docs/DESKTOP_READING.md#one-feed-on-paired-readers) once in each paired browser. Local and Remote keep separate choices. Home handles automatic preparation.

In the two-tab layout, choose **Essences** for current accepted readings or **All articles** for every headline in the selected collection. Choose the default feed and a waiting experience in **Menu → Application settings**. From either feed choose **+ Prepare** and then **Prepare more Essences** for up to 5, 10 or 20 eligible articles. It uses the home allowance and leaves automatic preparation settings alone. The release uses the existing pinned local model with no paid fallback.

Try the inbox and all three waiting views offline. With Node 24, run `npm ci`, then `npm run preview:release` in a fresh source folder and open `playwright-report/Reading-Box-1.0.html`. This portable preview uses fictional articles and selectable batch states. No installation, pairing or model is needed to open the generated file. The separate built-in demo has eight fictional articles and three deterministic summary depths. The fourth depth opens the original.

On a wide screen, choose **Original** beside the date to read the available publisher text in a side panel. The headline keeps your preferred reading depth. Press **Escape** in the article or choose **Back to list** to close it. On a phone, tap the date for Original, Save or Archive. The menu contains collections, subscription management, sync, appearance and preparation. Find search, filters and grouping under the magnifying glass.

Choose **Menu → Application settings → Reading depths** to show or hide Brief and Understanding. **Brief starts on and Understanding starts off.** The choices sync with paired readers. Turning a depth off keeps accepted readings and positions. The first batch from each subscription counts as history, even after reactivation.

[Reading paths and sync](docs/READING_PREFERENCES.md) · [Article reader comparison](docs/READER_CLARITY.md#visual-comparison) · [Inbox comparison](docs/reading-first/README.md) · [Preparation, privacy and workload](docs/READING_FIRST.md) · [Earlier upgrade and private diagnostic](docs/READING_FIRST_WINDOWS.md)

To try the real interface with fictional subscriptions, use Node 24 in a separate checkout, run `npm ci` and `npm run preview:reading`, then use the printed localhost address and one-time code in a fresh Guest profile. Scroll past 40 items, open the first Brief or choose its date for actions. This temporary library uses handwritten fixtures and never calls a model. Press Ctrl+C and close the Guest window when finished.

The real RSS owner preview runs the reader and collector on your PC. Pair the browser, add a publication and read permitted articles offline. [Windows and Android walkthrough](docs/RSS_OWNER_PREVIEW.md)

**Two Windows installations and a Pixel** can use the [hybrid library handover](docs/HYBRID_PLAN.md). Keep the existing home collector and use a second local database and Qwen on the laptop. The two services exchange permitted data privately. The Pixel uses the home reader with cached offline access. See the [sync rules and optional hosting assessment](docs/HYBRID_ARCHITECTURE.md).

**Remote browser only.** A home PC and a Windows laptop can share a private library using [Tailscale Serve and separate browser pairings](docs/PRIVATE_DEVICES.md). The PC runs the only collector, database and local model. The optional private reader synchronises reading status, bookmarks, archives and per-depth positions. No public listener is required.

The normal reader (`npm run reading-box`) offers the [local Qwen personal beta](docs/LOCAL_QWEN.md). New installations start with summaries paused. With local activation, home can prepare new eligible deliveries. Older unread articles have a separate opt-in and a bounded reading window. [Upgrade rules](docs/READING_FIRST.md#upgrading-subscriptions-from-the-hybrid-release) explain how uncertain subscription history affects automatic preparation. The default daily allowance is 30 minutes of background work. Brief and Understanding stay on demand. Local mode uses only the pinned Ollama model and has no paid fallback.

### Earlier modes and development history

These are retained for existing records. Keep the paired 1.0 installations on the local-only launcher. No additional models or external services are required.

The separate **paid personal AI beta** (`npm run reading-box:beta`) can generate real Essence, Brief and Understanding with OpenAI GPT-6.1 Terra. Simple announcements open at Essence. Articles with more supporting detail open at Brief if enabled. Choose **More detail** to request the next enabled depth. Paid generation starts off. Enabled depths with valid cached readings and Original remain available while paused. [Windows setup, costs and acceptance checklist](docs/PRIVATE_AI_BETA.md) [Inspect or replay a rejected answer privately](docs/PRIVATE_AI_BETA.md#private-rejection-diagnostics) · [Review-only recovery](docs/PRIVATE_AI_BETA.md#review-a-retained-understanding-without-generating-again)

For **publisher-passage reading**, run `npm.cmd run reading-box:passages` to read attributed publisher passages and Original using your existing library. The final AI verifier screen stopped after four requests. [Windows checklist and block A results](docs/FINAL_BLOCK_A.md)

Milestone 9 introduced cached Essences, adaptive reading and background preparation for new deliveries. The comparison harness supports local Ollama and separately approved external evaluations. [Windows acceptance, costs and blind review](docs/MODEL_EVALUATION.md)

Milestone 7B adds feed-first private originals, public-page fallback, partial word counts and resumable recovery for collected articles. [Windows walkthrough and availability evidence](docs/PRIVATE_CONTENT.md)

Milestone 7 adds bulk and date-based archiving with Undo, and local JSON backup and restore of reading state and explicitly exportable content. [Windows acceptance steps and RSS-only device checklist](docs/ARCHIVE_AND_PORTABLE_DATA.md)

Milestone 6 adds offline search, publication and topic filters, independent status filters, length sorting and publication groups. [Test inbox search on Windows](docs/SEARCH_INBOX.md)

Milestone 5 adds OPML 2.0 import previews, nested folders and active subscription exports. [Test portable subscriptions on Windows](docs/PORTABLE_SUBSCRIPTIONS.md)

Milestone 4 adds on-demand, permission-checked publisher originals with structured text, licensed figures, offline copy and publisher handoffs. [Test faithful originals on Windows and Android](docs/FAITHFUL_ORIGINALS.md)

Phase 2 milestone 1 upgrades an existing library in place. [Windows setup and upgrade walkthrough](docs/LOCAL_LIBRARY_UPGRADE.md)

Phase 2 milestone 2 adds a local RSS, Atom and Substack collector. Try it from PowerShell or through the Subscriptions inbox. **Keep the service running on an awake, connected PC to collect while the reader is closed.** [Start, stop and test the feed service on Windows](docs/DURABLE_FEED_SERVICE.md)

![Desktop reading desk with the Essence stage open](docs/preview/desktop.png)

Choose **Appearance** in the subscriptions menu or the fictional demo header to switch between Light, Dark and System. System follows device changes automatically. The browser remembers your choice for future visits, including offline reading.

[Dark desktop reader](docs/preview/desktop-dark.png)

## Try the demo

Use Node.js 22.12 or newer and run these commands from the repository directory.

```sh
npm ci
npm run dev
```

For the demo, use a separate browser profile and an unused port. Open the local address Vite prints. In this demo the wide layout keeps the inbox beside the reader. A narrow window or phone opens the article on its own screen.

1. Open **The night train that carries a library**. Use **More detail** to move from one sentence to one paragraph, three paragraphs and the original. **Read original** skips ahead from any summary. The small book beside a list item goes straight to its original.
2. Try **Copy summary** and **Copy full article text** from the same summary stage. The latter includes the last paragraph. Save the article, archive it, then reopen it from Saved. Back returns to the list. The next open resumes the last depth and scroll position.
3. Expand **Reader discussion** beneath the original and open **View original comments**. The labelled demo publisher page works offline. Try the tide article for an excerpt or the Folded Letter newsletter for an article without a public link.
4. Select **Fictional demo** in the header to inspect the mock request counter. Opening the inbox or a complete Original makes zero requests. A new, supported summary depth is cached after its first successful request.

[Phone inbox](docs/preview/mobile-inbox.png) · [Phone reader](docs/preview/mobile-reader.png) · [Phase 1 verification and device checklist](docs/PHASE_1_REVIEW.md)

### Install or test offline

Build the production edition once and keep the preview server running.

```sh
npm run build
npm run preview -- --port 4173
```

To try a prebuilt copy, download **reading-box-preview** from the PR’s successful GitHub Actions run and extract the ZIP. With Python 3 installed, open a terminal in the extracted folder and run `py -m http.server 4173 --bind 127.0.0.1` on Windows, or `python3 -m http.server 4173 --bind 127.0.0.1` on macOS or Linux. Open `http://localhost:4173`.

On **Windows**, open `http://localhost:4173` in Edge or Chrome. Use the browser’s install-app command. After the first online load, the service worker caches the shell, bundled fonts, article assets and local mock inputs. Reload once before disconnecting. The installed app can reopen offline and serve previously unrequested fixture depths.

On **Android**, use Chrome with trusted HTTPS or device loopback. For a USB-connected test phone with Android platform tools and USB debugging enabled, run `adb reverse tcp:4173 tcp:4173` on the computer and open `http://localhost:4173` on the phone. Chrome’s menu offers installation on supported devices. An ordinary HTTP LAN address lacks the secure context required for the PWA and Web Crypto. Each browser profile keeps its own reading state. To keep an existing library when updating to Reading Box, open it with the same browser profile, host and port. When upgrading an older installation, open the address printed by `npm run reading-box`. In subsequent releases, choose **Update Reading Box** from the list when you are ready. The browser or OS controls the installed app’s launch screen and the timing of an updated installation name.

## Data boundaries and limitations

- The fixture adapter supports RSS-style deliveries with GUIDs and plain-text newsletters with Message-IDs. Publication date falls back to a labelled received date. Complete, excerpt and unavailable bodies have distinct presentation and copy controls.
- Dexie stores the articles, independent saved/archive flags, reading depth, scroll offsets and generated summaries in IndexedDB. A source edit retains the article ID and flags. Successful summaries use a key containing the local reader scope, article, body hash, coverage, stage, model and prompt versions.
- The mock reads authored responses from same-origin demo assets on demand. No article is submitted to an external model. Browser storage can be cleared or evicted. Portable backups are local files you choose to save. Each browser profile keeps its own library.
- All demo publishers and discussion destinations are fictional. The post and discussion links stay within the local demo. Browser sharing hands the selected publisher URL to the device share sheet or copies it. A localhost link resolves on the receiving device only if it is running the same demo.
- The local service supports subscriptions and tracks observed articles in SQLite. The Subscriptions inbox manages real publications separately from the fictional demo. It supports permitted originals, offline search, bulk archiving, OPML for subscriptions and JSON for the reading library. External AI requires separate provider and budget approval. [Phase 2 delivery milestones](docs/PHASE_2_PLAN.md#delivery-milestones)

The approved Phase 2 plan describes the first real-feed preview at milestone 3 and the separate decision about paid summaries. [Read the Phase 2 technical plan](docs/PHASE_2_PLAN.md)

## Verification

```sh
npm ci
npm run format:check
npm run lint
npm run typecheck
npm run test:unit
npm run build
npx playwright install chromium
npm run test:e2e
```

Playwright builds and serves its own production preview on port 4180. The default projects cover a desktop viewport and a touch-enabled Pixel 7 viewport. Set `READER_BROWSER_CHANNEL` to `chrome` or `msedge` and use `npm run test:e2e -- --project=desktop` to exercise an installed desktop browser.

The PR checks also run on Windows Edge and Chrome and tap through the reader on an Android 15 emulator. The Android check uses the emulator SDK’s bundled Chrome and a loopback connection to the built app.

The original application and fixtures use the repository’s MIT licence. Vite includes third-party package and bundled font notices in the production build.
