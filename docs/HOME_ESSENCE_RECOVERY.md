# Maintaining local Essence recovery

The home collector is the authority for these inbox previews. The normal reader serves them from its existing cache and change index. The publisher link remains available. An inbox preview can be useful without reusable evidence passages. The service must never create a passage reference for a source it did not retain.

## Find an installation

On a Windows home PC, inspect the registered installation before assuming a checkout is active. The registration lives under `%LOCALAPPDATA%\Reading Box\startup-1`. Read only the fields you need from `links.json` (active root, Node, shell and browser), `startup.json` (role, data directory and port) and `status.json` (running process). Do not dump these files into chat or version control.

The owner's PC may be running a separately patched build based on the continuous-preparation release. Compare the registered root, local repair manifest and runtime checks with the maintained revision. Merging a PR does not update installed files. Follow [Windows release and rollback](RELEASE_1_WINDOWS.md) and the [desktop guide](DESKTOP_READING.md) for a switch. These changes include service code, so a reader-only update is insufficient. Preserve the full data directory, including any private selection files. Verify the existing Ollama pin, disabled cloud features, private HTTPS and paid pause. Keep the previous application and launcher until the new ones pass.

On the original handover machine a separate local handover, if present, lives at `%LOCALAPPDATA%\Reading Box\safeguards\CURRENT-HOME.md`. Treat it as a snapshot and recheck live state. It contains no material needed by CI.

## What changed

- A withheld continuous job is counted against its article and change sequence. The preparation report remains available after rejection and restart.
- Syndicated prose has narrow exceptions for a mixed free/subscriber promotion and personal credential-storage advice. Explicit storage, paywall, copy and AI restrictions still apply. Structured feeds have a finite 128 KiB text limit. Page limits are unchanged. Only a separately permitted description can serve as a fallback for oversized content.
- A selected public RSS description may be processed by local Qwen during an ordinary delivery, labelled **From feed description**. The original stays subject to its storage rules. The restricted source and its quotations are not saved. This is a description of the feed entry, not proof of the full article's claims.
- A separately supplied, reviewed Essence is labelled **From pasted text**. The source stays out of the service database, pairing traffic and reading cache. A saved paraphrase is visible on the paired home readers, including offline after it has been received. No automatic transfer of a restricted original or its new reading to a separate installation is implied.
- The continuous policy still marks uncertain outputs **Unverified**. Count readiness separately from factual support. An unverified result can reflect limited evidence, sampling, a simplified retry or an inconclusive review. A warning alone does not determine accuracy.

## Automatic recovery on the home collector

The home worker handles the newest 100 active, unarchived inbox entries while continuous preparation is enabled. It runs without a browser. After the normal feed attempt stops, a missing preview can use an independent publisher feed. Discovery follows a public same-origin declaration or a conventional feed path. Check the publication, permanent identifier, date, title and article URL. An ambiguous, withdrawn or restricted edition must not be used. A different source never grants storage rights to the registered feed. Keep the original subscription and article identifiers. Use the existing page grant for an eligible original, then a permitted, temporary description from a normal feed delivery, then an optional [labelled newsletter](GMAIL.md). The paste tool stays manual.

Publisher checks share the serial public downloader and its robots and publisher policies. Allow at most three checks for one revision with delays of one hour and then one day, respecting longer publisher delays. Keep only the revision, attempt budget, next check time and input fingerprint. Dispose of unused temporary descriptions within ten minutes. Verified publisher-feed and description previews carry their own labels without invented offline passages.

Try stronger references before changing a line. A failed factual review cannot be reversed by assigning a different citation. One fresh paraphrase must pass both normal reviews using the full available text plus a separate review of the cited passages alone. Keep the existing line and warning on any failure. An oversized edition stays marked as sampled. A personal warning review is evidence about the available source, never a guarantee of factual accuracy.

## Private feed selection

This is an explicit, bounded maintenance operation. The automatic path above is independent. No request file means no new selection. Keep the two JSON files below in the registered home service data directory only, outside the repository and any shared folder. Only select an existing permitted public RSS description after reviewing the applicable terms. This feature does not fetch pages, alter polling schedules or change publisher permissions.

1. For a selected article, use the service's current metadata and `digest(sourceId)` from `service/types.ts`. Select by article ID, source ID digest and the **original unmarked** revision, never by a moving feed position. A private `description-request.json` contains one feed ID and up to 24 items. Use the format below, replacing placeholders with local identifiers. Each digest and revision is 64 lowercase hexadecimal characters. Preserve the original selection for its marked editions on subsequent deliveries.
2. The home service reads the selection at startup. Use a controlled restart. An eligible, unchanged, same-origin description is held briefly in memory for continuous local preparation. Active, unpaused local preparation is required. A cache hit, changed fingerprint, withdrawal, subscriber gate or explicit restriction prevents reuse. New or absent descriptions are never inferred from a headline.
3. A separate, deliberate one-time rephrasing request for an unchanged first failure may be recorded in `description-once.json` with `id`, current **marked** `revision`, current job change sequence `seq`, and `issued` in Unix milliseconds. This expires in one hour and is restricted to the held invalid summary in the current inbox. It preserves the original failure record. Do not clear job history to manufacture another attempt.

```json
{
  "feed": "fictional-feed-id",
  "items": [
    {
      "id": "fictional-article-id",
      "source": "<digest of the source ID>",
      "revision": "<unmarked source revision>"
    }
  ]
}
```

## Read pasted text on Windows

Use the registered home checkout, Node 24, PowerShell 7 and the existing Brave profile. From that checkout run `pwsh.exe -NoProfile -STA -File .\tools\Read-Pasted.ps1`. The optional `-ArticleId` parameter preselects a matching missing article. Use a shortcut targeting the registered shell and the script inside the active application. If upgrading from a separate personal helper, preserve the old shortcut for rollback and point its replacement to the new script.

1. Pick the destination by title, publication and date. **Open original** opens the selected HTTPS link in the registered Brave profile only on a click. Paste only text you may use. The tool does not visit pasted links.
2. Choose **Essence** and **Summarise locally**. Check the paraphrase against the text. Confirm the destination and choose **Save to feed** within ten minutes. Editing the input, selection or depth clears the pending save. The service checks the edition, settings, rights, active work and existing results again at save time. A stale or failed preview cannot be saved.
3. Refresh the feed to see the label. Private preview and Brief remain disposable. No free-form text is accepted by the save endpoint. Only a checked draft held by the service can be saved, once. The helper uses the home installation credential over loopback. Browser sessions and remote access cannot call these operations.

## Maintenance checks

Run the regular repository checks, including the unit suite and both inbox recovery browser tests. Use `node tools/paste-reading.mjs --check` for a fictional client/service round trip and `pwsh.exe -NoProfile -STA -File tools/Read-Pasted.ps1 -Check` for the Windows controls without a live library. The release script checks the SHA-256 of the reviewed client. If it changes, review the diff and update the pin after formatting the LF checkout. With a registered home installation, `-CheckLive` checks the picker and optionally the selected link configuration without opening it or generating a reading.

For live validation compare aggregate inbox counts with the local service, retain any existing warnings and verify prior cache hashes, references, pairings and financial state. Do not run publisher smoke tests on the private library or attach private inputs to a PR.
