# Try the personal AI beta on Windows

Reading Box can use **GPT-6.1 Terra at medium reasoning effort** for a private reading experiment. The first launch permits zero paid requests. You can inspect the reader and settings before supplying an OpenAI key or approving generation. The independent production acceptance screen failed. Generated text can contain unsupported interpretations even after a source review. [Block A results](FINAL_BLOCK_A.md)

## Reading depths and slow replies

A headline opens Brief when the available edition supports it, or Essence for a simple announcement. The device and service use the same local rule to recommend a starting depth. **More detail** explicitly requests the next depth, including one beyond that recommendation. The recommendation considers distinct points, developed paragraphs, attributed perspectives, explanations, measurements and qualifications. Repeated material, navigation and acknowledgements add no depth. A compact argument can qualify for Understanding. A long list of similar notices can still open at Essence. This rule estimates usefulness. Rights, evidence and source review still decide what may be generated and displayed.

The Debian election announcement normally shows Essence and Original. The Windows trial report identifies **Commons Stories, Part 1** and flags its source completeness as unverified. The publisher titles it **Commons Stories: Part 1** (27 October 2026). Its cached Brief brings together several perspectives. From Brief, **More detail** requests Understanding. Part 3 was the separate publisher-formatting check. [Part 1 publisher edition](https://creativecommons.org/2026/10/27/commons-stories-part-1/) · [Earlier Original check](FAITHFUL_ORIGINALS.md)

Original is always a separate action. A previously saved deeper answer for the current edition is available under **Previously cached depths**, including when offline. A new Understanding must add source-supported reasoning. If a validated draft only repeats sentences from an already cached shallower answer, the service skips paid review and remembers the outcome.

The Windows trial recorded a generation timeout at the old 55-second cutoff, before source review and without a provider receipt. The ledger cannot establish whether the provider completed that request. The service now reads provider progress events, keeps a time limit on inactivity and enforces an absolute limit even while events arrive. For Essence, Brief and Understanding, respectively, inactivity limits are 55, 55 and 90 seconds. Absolute limits per dispatch are 75, 90 and 120 seconds. The reader offers an attributed passage immediately when available, while the draft and its citations are checked. Only a complete, reviewed answer can replace it. These deadlines allow a slow request to finish. Live model latency has not been remeasured.

## 1. Start with your existing library

1. Use Node.js 24 and your usual Windows account. Stop the old Reading Box service with **Ctrl+C**. With the service stopped, keep a verified copy of the **entire** service data directory outside the source folder. It includes the database, pairing records and any SQLite sidecar files. The first service or diagnostics command upgrades schema 8 or 9 to schema 10. Earlier builds cannot open schema 10. Restoring a pre-upgrade backup into a separate directory recovers only the data present when that backup was made.
2. Extract the exact commit ZIP linked in the PR into a new Downloads folder. Open that extracted folder (the one containing `package.json`) in PowerShell. Your browser profile and service database remain in their usual locations.
3. Run these commands. The **25-cent installation limit** is recommended for the first check. Reading Box also enforces a $5 ceiling per UTC calendar month.

   ```powershell
   npm.cmd ci
   npm.cmd audit
   $env:READING_BOX_DATA_DIR = Join-Path $env:LOCALAPPDATA 'Reading Box\feeds'
   $env:READING_BOX_READER_PORT = '5173'
   $env:READING_BOX_AI_CAP_CENTS = '25'
   npm.cmd run reading-box:beta
   ```

4. In your **existing Brave profile**, open **http://localhost:5173/api/open.html**. Use **Update Reading Box** if offered. The hostname and port identify the browser library. The existing pairing, subscriptions, bookmarks, reading positions, appearance and permitted Originals carry forward. In **Manage subscriptions → AI summary settings**, look for **Experimental personal AI beta** and an unchecked **Enable paid AI generation**.
5. To stop the reader and collector, press **Ctrl+C** in this terminal. Keep the service running on an awake, connected PC for scheduled feed polling and automatic Essence while the reading window is closed.

## 2. Enable paid reading when you decide

1. Use an OpenAI project key with Responses API access to `gpt-6.1-terra`, billing available and API data sharing for training turned off. Check your project's current Standard pricing against the schedule below. The service uses `store:false` and an explicit 30-minute prompt cache. OpenAI's standard abuse monitoring can retain content for up to 30 days, subject to legal exceptions. [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data) · [API pricing](https://openai.com/api/pricing/)
2. Stop the preview with **Ctrl+C**. In the **same PowerShell window**, supply the key at the hidden prompt, then restart. The key is held in that process environment. It is never entered into Brave, written into the repository, placed in a URL or included in a Reading Box export.

   ```powershell
   $env:OPENAI_API_KEY = [System.Net.NetworkCredential]::new('', (Read-Host 'OpenAI project key' -AsSecureString)).Password
   npm.cmd run reading-box:beta
   ```

3. Reopen the same Brave address. Under **Manage subscriptions → AI summary settings**, review the service, model, permitted inputs, estimated usage and queue counts. Select **Enable paid AI generation**, set **Monthly limit (USD)** to **0.25**, tick the paid-use and training confirmation, then choose **Activate paid personal beta**. Supplying a key or having previously approved an evaluation does not activate the beta.
4. **Refresh usage** shows billed token counts, estimated spend, reservations, and work deferred by budget or other causes. To pause, uncheck **Enable paid AI generation** and choose **Save summary settings**. A request already sent can finish and incur its reserved cost. The saved decision survives service restarts. After pausing, new activation uses a fresh delivery cutoff. To return to publisher reading, use the passages command from this same source folder. To remove the key from this PowerShell session after stopping the service, run `Remove-Item Env:OPENAI_API_KEY`.

## 3. Check the refinement with generation paused

1. Keep the verified backup, your existing service data directory, Brave profile and port 5173. Stop the previous service with **Ctrl+C**, start the updated beta from its own source folder and open the same localhost address. Confirm **Enable paid AI generation** is unchecked. The diagnostic migration keeps existing pairing and caches.
2. Open the election headline. Check that it opens Essence, the depth bar offers Original, and the book shortcut still reaches the final term date. Open **Previously cached depths** to revisit a Brief or Understanding saved by the earlier beta.
3. Open **Commons Stories: Part 1**. Check its cached Brief, supporting passages and unverified coverage label. With paid generation still off, choose **More detail**. A reviewed Understanding opens from cache. An uncached depth shows the paused message and the publisher reading path. Return to Brief, disconnect Brave and reopen the saved depths. Restore connectivity afterwards.
4. In settings, check that confirmed spend and the outstanding reservation match the paused trial. The read-only command `npm.cmd run ai:billing -- service list` shows recorded phases and diagnostic codes for new transport failures. An older timeout can have empty diagnostic columns. Only reconcile a charge against an attributable provider receipt.

## 4. Optional live check after separate owner approval

Pick two already retained articles eligible for external processing, ideally a complete edition such as the reviewed Debian election article and a substantive licensed excerpt. An article without an external processing basis can serve as an additional free fallback check.

- Before activation, use the book shortcut. Verify Original opens immediately, the saved state and position are familiar and starting the reader has created no paid usage.
- After activation, tap a headline for the suggested depth. Expand **Supporting passages**. Compare a factual claim, a quotation or number, and an important qualification to Original. Check the coverage label on the excerpt.
- On an edition offering **Understanding**, select it, then reopen **Essence**. A headline or Original never requests Understanding automatically. Record an inaccurate answer, a surprising refusal or an advisory in your private notes. Reopen a completed depth and check usage again. Cache hits cost $0.
- Leave the service running, close Brave, then reopen after a new eligible delivery or source revision. Its Essence can appear below the headline without opening it. Historical editions stay on demand. The arrival of a new feed item depends on the publisher and polling interval.
- Open each cached depth once in Brave, then disconnect the browser and reopen it. Check the cached answers, source labels and retained Original. Reconnect, pause paid generation and try a previously unopened depth. It should offer a reason, an attributed passage where available and Original or the publisher link.

**Estimated cost for the first check.** If two developed articles each support all three depths, six uncached depths normally make twelve requests, one generation and one review per depth. At an illustrative 3,000 input and 1,200 billed output tokens **combined across both requests per depth**, six depths cost about **$0.054**. Each depth allows at most one additional metered formatting repair. New deliveries, longer articles, reasoning tokens and repairs change actual usage. An excerpt with too little usable evidence can cost $0. Cached results cost $0.

**Maximum initial Reading Box exposure.** With the installation and reader limits above, reservations and settled service usage for all articles and all call types share **$0.25 per UTC month**. Disable generation after the check to avoid usage in the next month. Other applications using your OpenAI project, currency conversion and tax are outside this service ledger. To use more later, change the installation limit, restart and explicitly save your desired monthly limit in the reader. The installation maximum is $5 even if a larger value is supplied.

## What the beta sends and displays

- The service sends numbered permitted source passages and their coverage for generation. A separate request reviews the same edition with its title, author, publication, draft and cited passages. Neither request contains the owner's reading history, saved flags or browser credentials. Each depth starts from the source. Missing text, an explicit processing exclusion or lack of an applicable external basis leads to the local reading path.
- Eligibility uses the publisher's current rights, edition and available evidence. A substantive excerpt can support an answer about its own text. The application supplies complete, excerpt and unverified labels. Understanding permits one to three supported paragraphs.
- Generation must produce the expected structure, existing passage numbers and exact source quotations. A single fresh request may repair a diagnosed format problem. Broken supporting quotations or references, contradictory claims, an explicit unsupported verdict or an unusable source review lead to a reason and the publisher fallback. A structurally valid review that expresses uncertainty can display an answer with **Source review was uncertain**. The same model performs both calls and can repeat a mistake.
- The source revision, coverage, permissions, depth, model and beta policy scope the cache. A delivery change invalidates stale output. The service rechecks processing permission before each dispatch and before caching the result. An offline device uses the latest edition it received until it reconnects.
- Only deliveries or revisions after explicit activation enter the paid queue. The first batch on subscription or reactivation is historical. Metadata changes alone do not qualify. [Reading preferences](READING_PREFERENCES.md) govern deeper requests independently of paid activation. Earlier editions, including those collected while paused, can be requested individually. One background job runs at a time. Reader requests start during in-flight background work and take precedence over starting another background job. RSS collection and the inbox run independently.
- The provisional schedule per million tokens is $1 for ordinary input, $0.05 for cached reads, $1.25 for 30-minute cache writes and $5 for output including reasoning. The service reserves each call before dispatch using a conservative input bound and its maximum output. A budget pause can leave a locally checkpointed draft waiting for review. Relaunching or increasing the limit can resume that draft without another generation charge.
- The service checks model, tier and usage receipts. An ambiguous dispatch holds its maximum reservation, including across month boundaries, and cannot be repeated automatically. A receipt from the project billing view can be reconciled using the existing local ledger tool. Inspect it with `npm.cmd run ai:billing -- service list`. Receipts and billing information stay in the private data directory. [Billing reconciliation](MODEL_EVALUATION.md)

## Accepted Windows example

On 11 December 2026 the owner compared the cached Brief and Understanding for **Commons Stories: Part 1** in Brave and accepted both for the personal beta. Reading quality for this example is settled. Its edition remains **Completeness unverified**. This single example establishes no model-wide factual accuracy and does not change the production quality gate.

The later retained draft had a different outcome from the earlier discarded response described below. Its opening described the edition as an excerpt. Replacing only that opening with a neutral scope preserved the substantive wording, qualifications and citations. Source review supported display. The reader uses the edition metadata for coverage. Service validation and online and offline display check the rest of the prose for unsupported coverage claims.

## What has been tested

The automated tests use fictional editions, a fixture network transport, recorded receipt shapes, and a populated upgrade from the released passage reader. Offline replay also reconciled all 40 recorded Terra generation and repair receipts from the earlier independent run. Separately, the four real Block A verifier responses were replayed locally. The production gate withheld all four. Under the beta policy both faulty controls and one sound control still fall back. One sound control displays with an uncertainty advisory. These are previously seen controls. The replay measures application behaviour, and supplies no independent quality estimate.

The first owner trial exercised five successful depths and one timed-out generation. Responsiveness tests for this refinement use simulated delays, interrupted streams and recorded receipt shapes. A live speed comparison would require separate owner approval. The independent Block B evaluation remains sealed. Physical Android testing and local-model benchmarking are separate from this external-model beta.

## Private rejection diagnostics

The historical **Commons Stories: Part 1** Understanding rejection has **cause unknown**. The service discarded the returned draft. Its ledger entry cannot distinguish an evidence quotation mismatch from a quotation in the prose. The earlier generation timeout has a separate outstanding reservation.

Schema 10 adds a private SQLite table in the existing service data directory. Both the personal beta and the single-use runner write the exact numbered passages before dispatch. After a final response, the service settles a valid usage receipt and commits the unreviewed final output before running validation. A recording failure stops processing. A settled or uncertain dispatch keeps its duplicate guard. The normal reading cache still requires a successful source review.

The store holds at most 12 dispatches. It expires records older than seven days on service or CLI startup, inspection and new dispatch. New dispatches evict the oldest finished records first. Publisher withdrawals and edition changes purge the affected record with the delivery. Raw output, structured evidence and passages are available only through local inspection. Routine logs, reader responses, library JSON and OPML exports omit them. A full private service-directory backup includes them. Deleting a diagnostic leaves its billing entry intact.

Run these in the reviewed source folder, using your usual private service data directory. Replace `ID` with the numeric ledger ID from the list. Inspection prints private content to your terminal, so keep its output local.

```powershell
npm.cmd run ai:diagnostics -- list
npm.cmd run ai:diagnostics -- inspect ID
npm.cmd run ai:diagnostics -- replay ID
npm.cmd run ai:diagnostics -- delete ID
```

Inspection identifies the paragraph, evidence item and cited passage numbers when applicable. It displays the exact strings and a second rendering that makes whitespace and Unicode code points visible. Replay repeats the mechanical checks or reapplies the recorded claim-review response offline. A passed quotation match alone establishes no factual verdict. A recorded draft cannot enter the reader cache through replay.

### One foreground Understanding attempt

Use the article identifier, exact source revision, original held ledger ID and maximum additional USD micros from the approval request. From the updated source folder, set the installation cap and preview the plan without a key. The reader must already be paused at 25 cents.

```powershell
$env:READING_BOX_AI_CAP_CENTS = '25'
npm.cmd run ai:diagnostics -- plan $article $revision $held
```

Check the title, revision and total against the approval. **Only after fresh owner approval**, use a separate foreground PowerShell window with the same private data directory. Keep the normal reader paused and keyless.

```powershell
$secret = Read-Host 'Temporary OpenAI project key' -AsSecureString
try {
  $env:OPENAI_API_KEY = [System.Net.NetworkCredential]::new('', $secret).Password
  npm.cmd run ai:diagnostics -- run $article $revision $held $maximum --approve-once
} finally {
  Remove-Item Env:OPENAI_API_KEY -ErrorAction SilentlyContinue
  $secret.Dispose()
}
```

The first reservation permanently consumes this one-use attempt, including after interruption. The service checks the old hold, edition, permissions, cache and headroom before generation. It reserves each of up to three calls separately. One repair is possible only for eligible formatting failures. A distinct source review is mandatory before a result appears in the reader. On rejection, use the local list, inspect and replay commands for that dispatch. On success, open Understanding for that edition in the paused reader and compare its added detail with Brief and the cited passages.

### Review a retained Understanding without generating again

This option applies only to an unverified edition whose one-use foreground generation was rejected for edition wording. It cannot edit arbitrary prose or run a repair. Leave paid generation paused and both limits at 25 cents. A cached Understanding needs no recovery.

Use the retained generation ID and the original held ledger ID from local diagnostics and billing. The following command needs no key and makes no provider request.

```powershell
npm.cmd run ai:diagnostics -- review-plan $generation $held
```

The plan reports the source revision, one review maximum, combined cost bound and original ceiling in USD micros. Its fingerprint binds the retained answer, the exact derivative, source, permissions and approved cost. Only the opening “In the excerpt” before a comma or possessive may become “In the available text”. The original response stays unchanged. Review uses the same quotation, citation, repetition and claim checks as the personal beta.

For a future separately approved review, use the temporary-key handling above and replace the foreground run command with `npm.cmd run ai:diagnostics -- review $generation $held $fingerprint --approve-once`. The first reservation consumes this operation across restarts, even after a rejection or timeout. The existing hold still counts against the cap. Deleting a diagnostic cannot reset the ledger guard.

The private review diagnostic records the generation link, exact change and hashes, review packet, reply and finding under the normal retention rules. No second archive is created. Unsupported or invalid reviews stay out of the cache. An uncertain review retains the reader advisory. Use the existing launcher at `http://localhost:5173/api/open.html` to activate the updated offline reader if an older installed version still rejects the cached wording.
