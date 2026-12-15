# Reading-first acceptance evidence

[Gallery](reading-first/README.md) · [Algorithm and defaults](READING_FIRST.md) · [Physical acceptance and upgrade](READING_FIRST_WINDOWS.md)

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
