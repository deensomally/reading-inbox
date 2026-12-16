# Reading-first acceptance evidence

[Gallery](reading-first/README.md) · [Algorithm and defaults](READING_FIRST.md) · [Physical acceptance and upgrade](READING_FIRST_WINDOWS.md)

## Independent acceptance corrections

The starting point was [the reviewed PR #19 head](https://github.com/deensomally/reading-inbox/commit/8ff29d646cee03296ea30b5a7fb2b56ce599274d). Reproductions used temporary databases, production browser builds, fictional feeds and simulated responses. The [PR](https://github.com/deensomally/reading-inbox/pull/19) records the exact candidate commit, tree and hosted evidence.

| Scenario               | Starting behaviour                                                                                                                                                                                                           | Permanent check                                                                                                                                                                                                                                                                                                      |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Initial backlog        | All 1,000 January 2019 entries entered automatic work even though the arrival estimate excluded them. At a simulated 20 seconds per job, 89 finished, 911 remained, and one more finished after restart on the next UTC day. | No automatic work before or after restart. With history enabled and an explicit buffer of four, four qualify. A later new delivery and actual revision go first. An independent foreground request still works.                                                                                                      |
| Publication disclosure | Opening Field Record above Northbound in the 46-story preview moved the heading from 145 to −5,586 CSS px.                                                                                                                   | Exercise adjacent controls by keyboard and touch in both directions, including already virtualised neighbours. Require the activated heading to remain visible within two pixels when space allows.                                                                                                                  |
| Disappearing article   | At 412 × 915 in a 10,000-item offline library, the return lost the next mounted story or focus. The local reproduction varied with block timing.                                                                             | Dispatch 03637 leaves Unread. Dispatch 04002 must receive focus and stay within two pixels of its measured position. One local run measured 174.45 before and 174.33 after. Also remove a Saved item, restore an archived item under search and grouping, reload offline and remove a focused item from another tab. |
| Delayed tab            | Two tabs and the offline cache reverted to the older wording after an inbox or full-index reply arrived late.                                                                                                                | The accepted same-revision replacement survives late responses, service restart and offline reload. Delayed rejections cannot delete a newer result. A newer rejection clears earlier readings and fences delayed successes.                                                                                         |

Run the service checks with `npx vitest run tests/preparation.test.ts tests/hybrid.test.ts tests/reading-preferences.test.ts --no-file-parallelism`. Run the browser reproductions with `npx playwright test tests/e2e/acceptance.spec.ts tests/e2e/reading-depths.spec.ts --workers=1`. The full workflow also exercises gestures, Windows upgrades and native emulator Chrome.

Independent follow-up included lost preference replies for known and unmapped editions, a preference change during authentication or a publisher check, cache-only reopening, restarting after an interrupted laptop import, repeated identifiers and URL aliases, headline-only first observations, metadata-only edits, and a second movement after rendering a group spacer. The fixtures explicitly separate true later deliveries from subscription snapshots. Earlier tests for the four-stage experience choose both depths. Upgrade checks separately assert the new defaults and unchanged activation and cache.

The [reading-depth matrix](READING_PREFERENCES.md) covers the default and three alternate configurations. Paired profiles exercise both services, the private HTTPS route, offline edits and a reconnect. The local fake transport counts generation and review separately. A prior personal-beta fixture checks the original credit, advisory, references, an exact 330 px reading position and an unchanged cache after hiding and reopening offline. Simulated cancellation checks keep ledger outcomes independent of the preference switch.

### Upgrading the service from PR #18

From a full Git checkout on Node 24, run `npx playwright test tests/e2e/arrival-upgrade.spec.ts --project=desktop --workers=1`. This suite uses the same pinned PR #18 release (`f36bfbd`) as the browser upgrade journey. It opens its actual service on disposable SQLite files, then reopens those files with the candidate. It uses fictional feeds, in-process authenticated replication and simulated generation and review. It needs no installed model, provider account or paired device.

| Scenario                                                                        | Reviewed build `505534b`                                          | Required result                                                                                                                         |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Reactivate, then refresh 101 unchanged entries after 30 minutes or two hours    | The report and queue showed 0 or 100 jobs depending on the delay. | Both show zero. The file hash stays unchanged during the report. A subsequent arrival still runs once after restart.                    |
| Sync two stories, upgrade, sync again, then refresh independently on the laptop | All three stories reached home but the third was marked initial.  | Only the third story receives one Essence and one review at home. The laptop receives the accepted result without a generation request. |

Other cases cover an interrupted 40-of-43 transfer, an empty feed, activation on either device, delayed and failed polls, a first offline refresh, a poll finishing during the handshake, a changed home feed, a title edit and withdrawal. The preparation tests also check repeated gaps, uninterrupted legacy feeds and the one-time repair of an earlier upgrade. Run the service checks above alongside the release suite.

### Timing and recovery

- Refine a search on the same offline Unread result. The same accepted Essence should remain mounted and the input should keep focus. Broaden the query to all dispatches. It should start at the top with one page, even when the narrowed result came from page seven.
- Hold the last browser edition read while a second tab commits a choice. The final preference check must stop a disabled request before dispatch, including after session renewal.
- Interrupt a first installation while it caches the offline app. Reconnect in the same window, then reopen the chosen reading offline with its customised depths. This check covers an abandoned registration with no active worker. The existing upgrade case covers preserving an active worker during reading.
- Delay the fictional Understanding draft while a matching sentence is already visible in a verbatim passage. Require all three generated paragraphs and the evidence control before restarting, after restarting and offline. The loading passage alone cannot satisfy the cache check.
- For upgrades via `/api/open.html`, verify that the service-worker check automatically reaches the paired inbox before checking its controls. In a separate delayed-launch reproduction, the old menu assertion expired while still on the update page. The paired inbox opened after the check completed. The passage-mode test observes requests throughout the handoff and requires the real headline before checking for absent summaries.
- In the 10,000-item search journey, deliberately focus the manual control before activation. Scrolling an unfocused control into range already triggers automatic loading. Check 40 rows before the tap or click, 80 afterwards and the receipt for restoring all 900 archived entries before closing the busy dialog. Separate touch and scrolling tests check automatic loading and persistence of the manual preference.

## Controlled comparison

Both production PWAs run in the same local Chromium session against the same indexed 10,000-item fixture. The baseline is [the hybrid release](https://github.com/deensomally/reading-inbox/commit/f36bfbd0ac2f887bd33a48e9ec2484bb920910d5). The second pass updates that origin using the production launch page. The mixed fixture includes short and long titles, varying article lengths, full, unverified, missing and partial sources, differing reading flags, unequal publications and a cached Essence on one in three articles. There are 9,000 unarchived items.

This table records a development run in Linux Chromium 159 at 412 × 839 CSS pixels, before the final keyboard and touch refinements. It uses synthetic motion and data. See [the pull request](https://github.com/deensomally/reading-inbox/pull/19) for the exact review head and its matched hosted results, including the separate Android emulator.

| Measure                                           |         Hybrid release |         Reading first |
| ------------------------------------------------- | ---------------------: | --------------------: |
| Input to visible results, p50 / p95               |             33 / 50 ms |            34 / 49 ms |
| Ordinary scroll, frame p50 / p95 / max            | 16.7 / 16.8 / 133.3 ms | 16.7 / 16.8 / 50.1 ms |
| Intervals over 25 ms / over 50 ms                 |                  3 / 2 |                 3 / 2 |
| Estimated missed 60 Hz intervals                  |                     14 |                     6 |
| Deep scroll, frame p50 / p95 / max                | 16.7 / 16.8 / 116.6 ms |  16.7 / 16.8 / 100 ms |
| Deep intervals over 25 ms / over 50 ms            |                  3 / 2 |                 2 / 1 |
| Deep estimated missed 60 Hz intervals             |                     10 |                     6 |
| Document elements at 80 loaded                    |                  1,451 |                   817 |
| Rows mounted at 320 loaded                        |                    320 |                    80 |
| Document elements at 320 loaded                   |                  5,514 |                   831 |
| JS heap after GC, 80 → 320 loaded                 |        11.6 → 14.9 MiB |       11.7 → 11.8 MiB |
| Maximum measured headline movement when appending |              58.625 px |                  0 px |

The material gains are fewer rendered nodes, flatter heap growth in this test and a steadier visible row while appending. Both versions are near the frame cadence at the 95th percentile and can still have slow frames. The small difference in search timings is within ordinary run-to-run variation. The 300 ms warm-index goal is a useful comparison, not a claim about every user interaction. In a separate run here, revised p95 search was 161 ms. Device load and the order of the two passes can change the ranking.

### How to reproduce

Use a full Git checkout with the released commits available, Node 24, `npm ci` and the matching Playwright Chromium installation.

```sh
npm run test:e2e -- --project=phone --workers=1 tests/e2e/feed-performance.spec.ts
npm run test:e2e -- --project=desktop --workers=1 tests/e2e/feed-performance.spec.ts
```

Look for `READING_FEED_BENCHMARK` in each log. Eight warm input events include broad prefixes, terms in permitted bodies, conjunctions, a specific result and no matches. The timer ends two animation frames after the visible count identifies the new query. With eight samples p95 is the worst observed sample. The independent existing offline search test uses 11 queries and logs `INBOX_BENCHMARK`.

Each scrolling pass samples 180 animation-frame intervals. Scroll down 5,760 px from an 80-item list, append six 40-item pages with the old manual action or current automatic loading, then travel 7,200 px back up. Measure an established visible headline across each append. The frame-loss estimate sums extra nominal 60 Hz slots from rounded inter-frame gaps. This cannot measure compositor presentation or hardware touch latency. Count mounted rows and document elements directly. Where CDP supports it, measure used JS heap after forced GC outside the timed regions. This excludes graphics buffers, native DOM storage, database size and the OS.

## Regression and independent review

| Concern                       | Evidence and corrections                                                                                                                                                                                                                                                                                                                              |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reading continuity            | A short offline list used to clamp near its top on Back before Essences arrived. Reserve measured heights during local reads. Restore an anchor shifted beyond the loaded page by dozens of deliveries. Ignore the bottom padding of an offscreen article. Preserve focus across block boundaries and on the next available story in Unread.          |
| Interaction and accessibility | Native Chromium touch, simulated edge and diagonal gestures, hold and release above modal buttons, keyboard actions and Undo, focus return, 150% and 200% text, reduced motion and axe checks. Preserve named publication disclosure state across new deliveries. Exercise the manual loading choice across reload, then re-enable automatic loading. |
| Workload                      | Test 50/25 selection, idle expiry, jumps in either direction, repeated filters, overlapping views, stale scans, clock boundaries, home hours, interruption, lease replacement, pause and promotion. Timings include failed checks. A permanently unfinishable item cannot consume an unlimited number of daily allowances.                            |
| Trust and data                | Check late answers, unsupported drafts, revision replacement, permissions, changed offline laptop editions, delayed browser responses, separate engine caches, same-revision peer reconciliation, cursor restart and filter pagination. Existing pairing, publisher, signing, accounting, offline, OPML, JSON, archive and Undo tests remain.         |
| Upgrade                       | Build the actual preceding PWA and service. Preserve the populated browser and database, opt-in, cache, rights and service worker. Exercise older release paths too. Corrected assertions follow relocated controls and the new excerpt qualification. Passage, author and attribution checks now exercise the article.                               |
| Availability                  | Read a prior database without adding preparation tables. Check missing and ambiguous evidence, permission, storage, length and withdrawal causes, cohort exclusion, distinct accepted depths and the absence of a performance estimate after short outages.                                                                                           |

Independent review covered service scheduling, integrity, multi-device behaviour, reading experience, accessibility and mobile UX. Reproductions became regression tests in `tests/preparation.test.ts`, `tests/reading-window.test.ts`, `tests/hybrid.test.ts` and `tests/e2e/reading-first.spec.ts`. The hosted Android journey also exercises the paired menu and both paging modes with taps, along with the comparative benchmark.

Opening search now transfers focus before the next keystroke so that an immediate Undo belongs to the search field. The paging check verifies both the touch state and persisted preference before closing and reloading. A trace of the separate 10,000-item offline journey showed a pre-scroll sample at 0 px, a tap at 1,711 px and Back at the same 1,711 px. That check now establishes a fully visible link and positive scroll offset before opening it. After a reload and Back, both the pane offset and the link’s position must be within 3 px of their starting values.

These are repository and fixture tests. No actual model inference, hardware timings, private titles, credentials, live account counts or physical acceptance are included. Use the [Windows and Pixel checklist](READING_FIRST_WINDOWS.md#physical-acceptance-checklist) for those follow-ups.
