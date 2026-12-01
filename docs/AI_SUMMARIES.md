# Private study summaries

Milestone 8 adds on-demand summaries to real subscriptions. Open a headline for Essence, choose Brief or Understanding for more detail, or use the book shortcut to go straight to Original. Returning to an article resumes its saved depth. Each requested depth reads the same source edition independently. Checking feeds, recovering text, browsing the inbox and opening Original use zero provider requests.

## Test on Windows

1. Stop the service with **Ctrl+C**. Back up its complete data directory while stopped and keep the same browser profile. SQLite advances from schema 5 to 6. To revert the service, use a working copy of the pre-upgrade backup with the older binary. That snapshot predates any new service observations. [Service and browser backup instructions](ARCHIVE_AND_PORTABLE_DATA.md#run-the-review-edition-on-windows)
2. In PowerShell, in the existing clone with Node.js 24, run the following commands.

   ```powershell
   git fetch origin
   git switch feature/phase-2-ai-controls
   git pull --ff-only
   npm.cmd ci
   npm.cmd run reading-box
   ```

3. Open the printed launcher in your usual Brave, Chrome or Edge profile on the same hostname and port. Keep the terminal running for new summaries and polling. Open **Manage subscriptions → Check for deliveries**. Your pairing, subscriptions, saved flags, reading positions and appearance carry forward.
4. Pick a previously unopened article with retained paragraphs. Open its headline. Check the **Simulated** label on Essence, then select **More detail** twice. Expand **Supporting passages** and compare each depth with Original. Try an excerpt and a publisher-only item. Look for a partial-source label or an explanation when there is too little material. Use the list’s book shortcut on another article and verify its Original opens directly.
5. Open **Manage subscriptions → AI summary settings**. Note tokens and estimated usage. Revisit a cached depth and check the counters again. Set the simulation limit to **0.00** or turn off new summaries. An uncached depth should explain the limit or setting, while cached depths and Original still open. Restore the previous settings to resume generation.
6. After opening a supported summary, stop the service with **Ctrl+C**. Reopen that depth in the installed reader. Try an uncached depth and use **Read original**. Restart with the same command. On Android, use the existing paired loopback setup. [Secure Android connection](RSS_OWNER_PREVIEW.md)

## Which articles qualify

| Evidence on the current edition                                                                                                                               | Local simulation or future private local inference     | Future external inference                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Lawfully retained public text, including an excerpt, with ordinary or missing licence metadata                                                                | Eligible for the owner’s private, non-commercial study | Requires a separate applicable basis                                                           |
| An applicable open licence permitting this use, including the recognised CC BY, BY-SA, BY-NC families, CC0 or public domain, or an applicable publisher grant | Eligible                                               | Eligible within licence conditions, including attribution and the private non-commercial scope |
| A no-derivatives licence or third-party material                                                                                                              | Private reading rules apply                            | The licence alone does not establish sufficient scope for this feature                         |
| Terms limiting processing to the device or reserving external text and data mining                                                                            | Eligible if private inference is allowed               | Blocked                                                                                        |
| A prohibition on inference, summarisation, storage or the copying needed for processing, or withdrawn text                                                    | Blocked as applicable                                  | Blocked                                                                                        |

A training-only reservation leaves inference eligibility unchanged. Neither the simulator nor any accepted future arrangement trains on the library. Publisher-only records have no text to send. A public preview can support an explicitly labelled summary of those passages. Existing authentication, robots, paywall and storage safeguards still govern acquisition. A temporary fetch failure can leave a previously permitted edition available. The browser learns of withdrawals on its next successful delivery.

Where the publisher’s terms or a statutory exception actually permit external processing, an operator can record a scoped basis in the private service directory’s optional `inference-bases.json`. Each entry requires a public `origin`, named `processor`, `kind` (`permission` or `statutory-exception`), `jurisdiction`, supporting `evidence` and ISO `validThrough` date. An expired or differently scoped basis cannot authorise dispatch. Explicit restrictions take precedence. No file is needed to use local summaries. Private study and computational-analysis exceptions depend on jurisdiction, lawful access, purpose and other conditions. Permission to transmit a copy to a commercial processor needs its own assessment. [UK CDPA section 29](https://www.legislation.gov.uk/ukpga/1988/48/section/29) · [UK CDPA section 29A](https://www.legislation.gov.uk/ukpga/1988/48/section/29A)

## Provider and spending controls

The shipped adapter works entirely inside the feed service. It selects source sentences and supplies passage references. The service validates stage shape, evidence IDs and support in the original sentences. Essence may join the lead claim to its explicit contrast with “but”. Both passages must support the result. Source text is passed as data and rendered as text. The provider has no tools, network transport or credentials. A sparse excerpt or an assertion that cannot safely stand alone may support fewer depths. This simulator exercises the reading workflow. Evaluating actual model fidelity, including non-English and complex arguments, belongs to the separately approved model evaluation.

Every request uses at most 32,000 estimated input tokens and 640 output tokens. Oversized inputs are refused intact. The simulator estimates a token as four UTF-8 bytes and uses illustrative rates of $1 and $4 per million input and output tokens. **Actual charges are $0.** The default monthly limit is $5. The owner can lower it in the reader. Set `READING_BOX_AI_CAP_CENTS` before service startup to set the hard service-wide ceiling, and `READING_BOX_SIMULATED_MODEL` to version the simulated engine independently of the PWA.

Before dispatch the service reserves the maximum estimated cost in one SQLite transaction. The personal and installation caps both apply per UTC calendar month. Identical simultaneous requests share work. A known pre-dispatch failure can retry once, while a provider cooldown defers retry. The service aborts at eight seconds. Uncertain usage stays reserved across restart and blocks resubmission of that request. Such reservations remain visible in settings. A production billing reconciliation process is part of integrating an actual provider. Original and previously validated depths remain readable.

Only the local simulator can be selected in this release. For a later evaluation, OpenAI’s API with training sharing disabled and Google's paid Gemini arrangement are candidates subject to a fresh terms, retention and region review. No keys are used in Milestone 8. Any future credential belongs exclusively on the service. [OpenAI API data controls](https://developers.openai.com/api/docs/guides/your-data) · [Gemini API terms](https://ai.google.dev/gemini-api/terms)

## Reproduce the coverage check

Run `npm.cmd run test:ai-eligibility` with internet access. It checks the 63 sampled Milestone 7B publisher identifiers against the current service policy and emits aggregate counts only. The review pull request records the dated results. The check uses the public feed edition and ordinary publisher-page recovery where appropriate. It distinguishes recorded eligibility, coverage and the input limit from successful generation at a particular depth. Rolling feeds and changing publisher pages can affect later runs. [Original 63-article sample](PRIVATE_CONTENT.md)

On 1 December 2026, the service matched all **63 of the original 63 articles** across six publishers. All 63 qualified for local summarisation and fit the input limit. There were **47 complete editions** and **16 excerpt or unverified editions**. The service identified an applicable external-processing grant for **27**. The other **36** remained local-only on the evidence available. This check sent zero articles to an external provider. A source can qualify for inference and still have too little evidence for Understanding. [Hosted cohort measurement](https://github.com/deensomally/reading-inbox/actions/runs/46544061682/job/142289998569)
