# Local Qwen personal beta

## Scope and plan

Use the existing Node service, SQLite cache, React reader and loopback Ollama transport. Keep the paid beta, its ledger and its provider routing separate. Start with a pinned, installed Qwen 3.5 4B build. This is a local experiment. The same small model can miss its own mistakes.

1. Replace copied evidence strings with sentence-specific passage numbers. Resolve them against the permitted edition, then apply the existing quotation, coverage and prose checks.
2. Ask a fresh local reviewer to check every sentence against its citations and assess the overall point in context. Fail closed on uncertainty, malformed replies and changed sources.
3. Reuse the existing delivery queue for new Essence previews after local opt-in. Request deeper readings only in the foreground. Keep old caches and settings distinct.
4. Check paused and active operation, stale permissions, cache reuse, queue ordering, source review and reader presentation with fictional fixtures. Keep private evaluation material out of Git and CI.

No mirror fetch, model download, remote fallback, training, new data store or automatic backfill. No assurance of accuracy follows from a successful structural check or a second pass by the same model.

## Essence revision

The first local trial found that a sentence can cite real passages while missing the author's position. For Essence only, Qwen now identifies the central point and qualification, writes a one-sentence line and selects the one or two passages that directly support the finished sentence. Two fictional examples in the prompt illustrate the desired level of detail. The alphabetically ordered response fields put prose before references. Only the sentence and references proceed to verification. Brief and Understanding keep their previous prompts, formats and cache versions.

A single local shortening step is available for a structurally valid 41–80 word sentence up to 650 characters. This happens after the citation, quotation, attribution and number checks. It receives only the original byline, draft and cited passages, with no ability to change the source references. Reading Box repeats mechanical validation on the result and reviews it against the original edition. A second failure stops the operation. Rejected reviews never invoke editing. The normal path uses two local calls and the bounded edit path uses three. The same opt-in, cancellation and permission checks apply throughout.

The revised Essence uses `ollama/qwen35-4b/4310275f6cc7/local-review-1/essence-2`. Earlier cached results remain available while paused or explicitly reading from cache. Changing versions does not backfill the inbox.

## Running the reader

Use Node 24. Run `npm run reading-box` or its explicit local equivalent `npm run reading-box:qwen`. The standalone collector (`npm run feeds:start`) uses the same local route. Keep one collector per data directory. For a disposable trial set `READING_BOX_DATA_DIR` to an empty directory and choose unused ports. For an upgrade keep the same directory, reader origin and browser profile.

In the paired subscriptions reader open **Menu → AI settings**, select **Enable local summaries** and choose **Save local settings**. Clear the same option to pause. The local switch starts off, requires no API key and leaves paid settings, spend limits and reservations unchanged. Existing paid approval never enables local inference.

The ordinary launch ignores `operating-models.json`. The separate `npm run reading-box:beta` selects the paid beta. To deliberately use legacy configured providers, including any previously authorised external providers, use `npm run reading-box -- --configured-models`. Select only one mode. The fictional demo and publisher-passage mode remain available.

For [Milestone 10 preparation](READING_FIRST.md), use **Menu → Essence preparation**. Home can prepare new eligible revisions. Older unread articles need a separate opt-in. Pause preparation to stop background work and retain the queue for new deliveries. Turning off local summaries instead also stops foreground requests and retains the activation cutoff rule on re-enabling. The laptop can request work from home and still works independently on demand.

## Reviewed model and settings

- Ollama 0.40.21 with `hf.co/HauhauCS/Qwen3.5-4B-Uncensored-HauhauCS-Aggressive:Q4_K_M` (`qwen35`, Q4_K_M).
- Required model digest `4310275f6cc70ead50de05572c74f4fd0abff2037fa9aeabce0358f38853a659`.
- Context 16,384 tokens, temperature 0, seed 52, keep-alive 5 minutes. Thinking, streaming and truncation disabled.
- Output limits in tokens are 540 for Essence, 500 for Brief, 920 for Understanding, 180 for shortening and 420 for review. Each message list is limited to 40,000 UTF-8 bytes. The operation has a 180-second timeout.

The service only connects to Ollama on `127.0.0.1:11434` for inference. Use a local-only Ollama instance with cloud disabled. The tag and digest in `service/qwen.ts` must already be installed. An absent or different build cannot start a summary. Publisher polling still uses the normal feed connection.

The service stores a separate per-owner opt-in and delivery sequence. Enabling again skips the paused period. An initial or reactivated feed snapshot counts as history, including OPML and laptop additions. Later new articles and genuine text revisions can qualify as fresh. The queue holds off while a reader is waiting. A headline asks for Brief where enabled and supported. Otherwise it opens Essence. Understanding requires an explicit request and starts off. [Reading preferences](READING_PREFERENCES.md) sync independently of local activation. Previous reviewed beta results for the same permitted edition can be reopened. Their original labels and advisories stay attached.

Ollama orders response properties alphabetically, so the schema prefixes sentence roles in reading order. The server resolves each sentence's one or two passage IDs, checks quotations, numbers and explicit reporting subjects, and sends a fresh context for source review. For paired references both links receive their own verdict. Every sentence and the overall point must also pass. Uncertain, missing and unsupported verdicts prevent display. No draft or review transcript is persisted by the service. The approved summary, passage IDs and model version use the existing edition-bound cache.

## Verification

Run `npm run test:unit` and `npm run test:e2e -- --project=desktop tests/e2e/local-qwen.spec.ts`. These tests use synthetic replies and a disposable library. Browser tests cover opt-in, background and foreground requests, restart, offline access and supporting passages. Reports from private libraries stay outside this checkout.

### Queue recovery and shutdown

A reader requesting the same Essence shares the running job. An uncached foreground request for a different reading interrupts background generation. The queue defers the interrupted delivery and gives the reader priority. Stopping the service cancels active local inference. Re-enabling local AI limits the fresh queue to later deliveries and revisions.

The background worker retries temporary local failures at most three times after the first attempt, normally after 30, 60 and 120 seconds. An occupied foreground slot defers the job without using a retry. A model identity mismatch, unsupported review or oversized edition cannot supply a preview. The article retains access to publisher passages and Original, subject to permissions. The inbox leaves a clean headline. A late reply cannot populate the cache after cancellation.
