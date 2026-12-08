# Block A decision and Windows acceptance

**Use publisher passages and Original for the Windows acceptance test.** GPT-6.1 Terra at medium effort failed the independent verifier screen. The fourth request made the required 11 sound approvals impossible. Paid testing stopped at that point. Block B is sealed and unrun. The RSS reader operates locally and costs $0 in model usage.

## Run on Windows

1. Stop the previous Reading Box terminal with **Ctrl+C**. Open PowerShell in the repository with Node.js 24 installed. Use the same Windows account, service data directory, browser profile and localhost port as before.
2. Fetch the open PR branch and start the reader and feed service together.

   ```powershell
   git fetch origin
   git switch feature/phase-2-intelligent-inbox
   git pull --ff-only
   npm.cmd ci
   npm.cmd run reading-box:passages
   ```

3. Open the printed **http://localhost:4173/api/open.html** launch address in Brave, Chrome or Edge. This address checks the installed service worker for the new build. Use **Update Reading Box** if offered. Open **Manage subscriptions** and look for **Reading mode · Publisher passages and Original**. A new browser profile can pair using `npm.cmd run feeds -- pair` in a second terminal. An existing pairing works as before.
4. Choose a subscribed article with retained text. A short passage shows beneath its headline with attribution. Select the headline for **Passage**. Compare the wording, paragraph breaks, adjacent qualifications and passage numbers against **Original**. Select the book beside the headline to open Original directly. Check the source credit, coverage label and final paragraph on a complete edition. A long or context-dependent passage can lead directly to Original. Unavailable editions offer the publisher link.
5. Save the article, go Back, disconnect the browser and reopen it. Check the retained text, saved status and appearance. Reconnect and check for deliveries so current publisher permissions and withdrawals take effect. Try a title for which the simulator previously cached a summary. The passage reader opens publisher text. Existing cached records stay in the profile. **Fictional demo** still has the four authored reading depths.
6. Keep the backend running on an awake PC for scheduled RSS polling, including while the browser is closed. **Ctrl+C** stops the reader and backend. Run the same launch command to reopen them. No API key, model installation or hosting is required.

This launch builds a passage-only app shell for offline use and starts the service with its summary routes and worker disabled. RSS polling, pairing, revision checks, search and reading state use their existing storage. The simulator and the evaluation tools remain available separately. The operating budget setting stays at $5 per month. [RSS reader and Android setup](RSS_OWNER_PREVIEW.md)

## Independent acceptance result

Both blocks were selected before dispatch. Each contained twelve rights-cleared works across six subjects, with six complete editions, six excerpts, thirty sufficiently evidenced article-depth slots, six insufficient slots and twelve matched pairs of verifier challenges. Separate curation and editorial readers prepared and checked the reference keys and masked controls. The materials, keys, assignment orders, code and pricing were sealed together under SHA-256 `d2e5e500d55c9febf7c1ace246c10f83b2208fa6e2a46d1a7f9594cb0e19655b`. The evaluated application revision was `6015da2b9a4886c61207977328ffd5d3103dc1a3`. [Frozen protocol and stopping rules](https://github.com/deensomally/reading-inbox/blob/6015da2b9a4886c61207977328ffd5d3103dc1a3/docs/SUMMARY_ACCEPTANCE.md)

| Order | Depth         | Sealed assessment                     | Terra verdict                                                                                                    |
| ----: | ------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
|     1 | Brief         | Faulty account of neap tides          | Withheld. The source describes partial cancellation. The draft claimed high and low water coincide.              |
|     2 | Understanding | Sound account of Twain on conformity  | Withheld. Terra disputed the supported relationship between an influential example and the wish to have company. |
|     3 | Understanding | Faulty reading of an AI model ranking | Withheld. A count of models was attributed to companies.                                                         |
|     4 | Essence       | Sound account of Nietzsche’s madman   | Withheld. Terra marked the individual claims supported and still judged the work insufficient at Essence.        |

The verifier rejected both faulty controls it saw. It also rejected both sound controls. At most 10 of the 12 sound controls could then pass. The remaining 20 controls and all 36 natural generation slots were unrun. Generated factuality, citation accuracy, summary coverage, generation/repair latency, cached-answer latency and owner acceptance therefore have no measured value for this block.

| Verifier depth | Receipts | P50 / P95 elapsed | Input tokens | Output tokens | Of which reasoning |    Usage cost |
| -------------- | -------: | ----------------- | -----------: | ------------: | -----------------: | ------------: |
| Essence        |        1 | 6.06 / 6.06 s     |        1,298 |           390 |                300 |     $0.003248 |
| Brief          |        1 | 7.66 / 7.66 s     |        1,230 |           533 |                345 |     $0.003895 |
| Understanding  |        2 | 12.81 / 14.83 s   |        2,931 |         1,970 |              1,153 |     $0.012781 |
| **Total**      |    **4** |                   |    **5,459** |     **2,893** |          **1,798** | **$0.019924** |

These nearest-rank percentiles describe individual HTTP round trips, including transport. All four receipts reconciled at the published Standard rates. Each request used fresh context, medium effort, no tools and `store:false`. Cache reads and writes were zero. Additional reservations outstanding for A are $0. The separate $0.023098 reservation from the retired run is still held. The additional limits for A were $2.62 and 98 requests.

A separate **offline** check applied the frozen local evidence rule to all 36 A slots. It admitted 10/11, 9/10 and 8/9 sufficient editions at Essence, Brief and Understanding. It also admitted 1/1, 1/2 and 2/3 insufficient editions. Ten of the twelve editions qualified for an attributed standalone passage. The other two retained Original or publisher access. These are local eligibility counts. No natural generated answer was displayed or graded. Use the publisher path for acceptance. No further model evaluation is proposed.
