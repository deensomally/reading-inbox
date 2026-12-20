# Reading an article

## Scope and approach

Keep the inbox and collector unchanged. In the paired React reader, choose the reading path from the current permitted edition before mounting a depth. Reuse the service’s deterministic evidence check. Treat the adaptive recommendation as a starting point, separate from enablement, evidence and an accepted reading for this edition. Keep the collector authoritative for every request.

Group the unnumbered controls on the left and let them wrap. Keep the active underline, current step, native button behaviour and heading focus. Give the text the first substantial space below the headline. A limited edition needs a single explanation and a clear route to the publisher.

## Risks and checks

- A short preview says little about the length of an article. Check teasers, partial but useful reports, missing bodies, processing restrictions and subsequently recovered text.
- Offline, pending and recoverable failures must keep their recovery paths. Verify cached readings against the current revision, permissions, references and preferences. Never infer from a cache-only request.
- Exercise the four combinations of Brief and Understanding with keyboard and touch. Inspect narrow and wide screens, both themes and enlarged text. Compare production builds using the same fictional publisher, then run the full automated checks and hosted browser matrix.

## Visual comparison

These are Chromium screenshots of the same fictional feeds and simulated readings on [main before this change](https://github.com/deensomally/reading-inbox/commit/05c7f1f575a034c848b75db101c3c7c2b5e2a4ec) and the revised production build. The first three pairs approximate the supplied dark Pixel layout at 430 × 867 CSS pixels and 1.6× scale, excluding system bars. No device libraries or live inference were used.

### A preview with too little information

The same headline used to lead to a recommendation and an empty Essence. It now opens the permitted preview with one reason and one publisher action.

| Before                                                                     | After                                                                    |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| ![A preview with too little information before](reader/before-preview.png) | ![A preview with too little information after](reader/after-preview.png) |

### Two depths

Essence and Original stay together even when Brief and Understanding are disabled. The active label keeps its underline.

| Before                                          | After                                         |
| ----------------------------------------------- | --------------------------------------------- |
| ![Two depths before](reader/before-essence.png) | ![Two depths after](reader/after-essence.png) |

### Three depths

The summary starts just below the controls. Supporting passages and the limits of self-review stay accessible.

| Before                                          | After                                         |
| ----------------------------------------------- | --------------------------------------------- |
| ![Three depths before](reader/before-brief.png) | ![Three depths after](reader/after-brief.png) |

### Desktop in light mode

The same cached Brief at 1,366 × 830 CSS pixels.

| Before                                                     | After                                                    |
| ---------------------------------------------------------- | -------------------------------------------------------- |
| ![Desktop in light mode before](reader/before-desktop.png) | ![Desktop in light mode after](reader/after-desktop.png) |

### Narrow phone with enlarged text

All four depths at 320 × 720 CSS pixels with 200% root text. The page is scrolled to the controls so you can see the wrapping.

| Before                                                             | After                                                            |
| ------------------------------------------------------------------ | ---------------------------------------------------------------- |
| ![Narrow phone with enlarged text before](reader/before-large.png) | ![Narrow phone with enlarged text after](reader/after-large.png) |

To repeat, build each revision in its own checkout with Node 24, `npm ci` and `npm run build`. In the revised checkout with Playwright Chromium installed, run both commands, substituting the baseline build path.

```sh
node tests/reading/reader-capture.ts /path/to/baseline/dist test-results/reader before
node tests/reading/reader-capture.ts dist test-results/reader after
```

## Windows and Pixel handover

Only after approval, use the exact approved release on both computers. This change needs no database migration, new pairing, model download or change of generation settings.

1. Finish reading and synchronise the Pixel, laptop and home PC. Confirm no pending uploads. Follow the [existing backup procedure](READING_FIRST_WINDOWS.md#before-switching-versions) for private exports, clean shutdown and a fresh verified copy of **each** complete data directory. Keep both previous application folders, browser storage, shortcuts, pairing and backups.
2. Check the approved revision in separate application folders. Use Node 24 and run `npm.cmd ci`, `npm.cmd audit` and `npm.cmd run qwen:check` on each PC. Stop on a digest mismatch. Keep existing accounts, data directories, ports and private Tailscale routes. Follow [Home first](READING_FIRST_WINDOWS.md#home-first), then [Laptop and Pixel](READING_FIRST_WINDOWS.md#laptop-and-pixel) with the same hybrid launcher arguments. Verify one collector at home and the existing laptop identity.
3. Use the original paired profiles at `http://localhost:5173/api/open.html` on each PC and the existing private HTTPS origin with `/api/open.html` on Remote and Pixel while online. Accept an update from the inbox after finishing any open reading. Keep browser data intact. Confirm synchronisation, cached answers, positions, accounting and pairing. Preserve Essence and Brief on, Understanding off, Original accessible, automatic new preparation at home only, 30 minutes daily, historical work off and external generation disabled. Leave the installation cap and all reservations unchanged.
4. Open a tiny preview and a publisher-only item. Check the single reason, any permitted text, one publisher link and absence of empty reading options. Reopen a cached Brief and inspect the passages and attribution. Check Back, Save, Archive, keyboard focus, Android TalkBack, large text and both themes. Use a disposable fixture profile to try other depth settings without synchronising changes to the live library.
5. Reopen retained text and a cached reading from the installed inbox offline. Reconnect and check pending changes synchronise. Record physical-device results separately. To roll back, stop the upgraded services, keep their data, restore the previous launchers and apply the prior application from the inbox. Follow [recovery guidance](READING_FIRST_WINDOWS.md#recovery) before any data restore. Never overwrite newer edits with an old backup.
