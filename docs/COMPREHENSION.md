# A private comprehension experiment

This is a study on fictional text only. No change to the installed reader, model, caches, settings, history budget or replication protocol. The earlier study remains separate. No promotion on model approval rate.

## Plan and validation

1. Independently reconcile the frozen aggregate against the earlier runner. Validate the existing files locally, give a new assessor reordered anonymous drafts, and measure disagreement before resolving it. No new calls in this phase.
2. Use Node 24, built-in files and the existing loopback-only Ollama transport in an isolated command. Pin sources, implementation, profile, model manifest and evaluation order. Fail closed on a mismatch, stale measurements, heat, memory pressure, truncation or incomplete output. Test with injected records and simulated replies first.
3. Screen a direct generator, structured evidence with one or two sentences, same- and different-family review, a literal passage and a fallback strategy. Use the exposed fiction solely for development. Read exact drafts once per reviewer and reuse the results for paired comparisons. Measure safety failures, false refusals, utility, cost in seconds and hardware load.
4. Commit to one recipe before independent validation. Use a separate sealed, independently written set, matched challenges and two blind assessments. Keep withdrawals and missing generations in the primary denominator. Publish only aggregate counts. A small sample cannot establish safety, even with no observed errors.

A physical fit check precedes any request for model acquisition. Actual offload, cooling, quality, and all changes to production remain open decisions.

## What the designs test

The released code uses [one local build](LOCAL_QWEN.md) to generate and judge. The [earlier experiment](https://github.com/deensomally/reading-inbox/tree/3d6b1c919df47ee80f7b6ed004dec950172cc2c8/evaluation/essence) differed in planning, wording, passage selection and recovery. The same released review decided both arms. The alternative judge only voted in shadow. A sound but withheld draft, an incorrect approved draft and a correctly rejected draft represent different failures. A better judge cannot supply a missing central claim.

| Question                               | Comparison on identical fictional editions                                                               | Failure to look for                                                                                |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Does capacity help?                    | Hold the recipe constant across generator pins. Expose the mechanically admissible output before review. | More fluent unsupported detail, incomplete long sources, more latency                              |
| Does planning help?                    | `direct` vs `plan` with the same writer and reviewer                                                     | Wrong speaker or passages despite a plausible plan                                                 |
| Is compression harmful?                | `plan` vs `pair` with the same roles                                                                     | A second sentence may preserve a qualification or introduce another false claim                    |
| Does a reviewer help?                  | Score the same drafts after mechanical checks alone, same-model review and different-family review       | Accepting a fluent near miss, rejecting a sound line, never answering, or rubber-stamping controls |
| How much value comes from a quotation? | Score the literal choice independently for every edition and separately when the generated path fails    | An exact selection can be misleading out of context                                                |

The schema is visible to the model. A plan records the central claim, actual speaker, scope, passage numbers and limits before drafting in one call. The evidence set must match the cited ids. The reviewer sees the complete numbered edition, coverage and exact claims without plans, labels, previous answers or roles. Require all claim, citation, centrality, speaker, scope, qualification and genre votes to be supported. No repair, sample shopping or rescoring a failed vote. A second sentence has separate references. The released numeric, speaker, quotation, sentence and 40-word checks run per sentence, with a joint ceiling of 60 words for two. Reject changed canonical prose, duplicate lines and pure source copies. Local checks establish form and traceability. The blind assessment establishes semantic quality.

The deterministic baseline ranks self-contained spans of up to three contiguous sentences in one passage, using title overlap, repeated terms, attribution, contrast and position. It retains adjacent qualifications where possible. It copies exact text, never splices passages and can abstain. The hypothetical fallback is labelled **Verbatim publisher passage**, with attribution, edition scope and Original. Give it zero generated credit. For a publication product, prefer no line to a misleading selection. No card or status change is made here.

### Development result without inference

The development corpus is the exact fictional `cases.json` from the earlier revision linked above. The new menu screen rejected the previously admitted sign-in navigation. All 14 substantive editions were admitted and all three negative sources excluded. The 28 controls passed the mechanical checks. This is development evidence only.

We also graded all 14 literal selections, blind to the selection rule, grade keys and other assessor. Two independent Codex contexts gave 3 and 5 useful and accurate selections. The joint counts were 2 both, 1 first only, 3 second only and 8 neither. Observed agreement was 10/14, positive agreement 0.50 and Cohen's κ 0.317. Five cards had a disagreement on at least one axis. Independent referees resolved only the disputed fields, with recusal for previously authored examples. The final count was 4/14. Both initial assessors flagged a material qualification loss in one exact passage. The sailing condition was correct but the selection omitted the distinct standby-payment arrangement. This is a warning about presenting selections as representative, even though every word matched. **Zero** of those results is a generated Essence. These readings were selected on exposed fiction. The graders share a model family and are no substitute for independent human acceptance.

## Local protocol

Use a separate source folder and Node 24. The command imports the production validator and loopback transport as read-only code. It never launches the reader, opens the feed database, edits the queue, changes settings, installs weights, unloads a model or calls an external API. No publisher, browser, credential or subscription input. Pin the revision of this study and keep it outside any synced folder. All output below is private by default.

```powershell
npm.cmd ci --ignore-scripts
npm.cmd run comprehension -- check
npm.cmd run comprehension -- passages
npm.cmd run comprehension -- hardware
```

`check` is offline. `passages` produces a labelled fictional selection file. `hardware` uses only Windows and loopback metadata, with no inference. It reports CPU, logical processors, NVIDIA name, VRAM, temperature, driver, system RAM, available RAM, approximate model-volume free space, Ollama version, resident count and pin diagnostics. Confirm that the daemon uses the same model volume as the shell. A remote, renamed, changed, missing or incompatible build cannot enter a run. See [model evidence and resource assumptions](LOCAL_MODEL_RESEARCH.md) before authorising acquisition.

Study root is `%LOCALAPPDATA%\Reading Box Lab\comprehension-1`. Restrict this folder to the owner. Treat the journal, sources, grade files and disagreements as private. Only numeric reports, protocol identifiers and aggregate counts should leave the device. Never upload cards or modify a source study to make it pass.

### Reassess the old drafts offline first

1. Keep the old directory and both packets unchanged. The reader checks `%LOCALAPPDATA%\Reading Box\essence-study-1`, the original protocol and fixture seals, the 14 checksummed pair files, exact source metadata, paragraphs, draft text and ordered ids, 32 distinct draft/reference sets and seven complete first grades each. If the graded packet was kept separately, place a **copy** at `legacy\original-graded.json` under the study root. Otherwise it reads the original study's completed `blind.json`. Missing, edited or incomplete records require investigation. Never generate replacements.
2. Run `npm.cmd run comprehension -- blind legacy`. It freezes the original marks and receipt locally. Give an independent second assessor only the anonymous cards in `legacy\b` and the rubric below. Random filenames, one reading per file. No case number, original grade, vote, arm, timing or answer key. No assessor who saw the earlier answers or outcomes. Do not send private material to a hosted assessor.
3. Run `npm.cmd run comprehension -- seal legacy b`, then `npm.cmd run comprehension -- compare legacy`. Save both reports privately. Review the counts, including final versus first, paired recovery transitions, actual control votes and decisions on the same natural drafts. The original grades remain the original analysis.
4. **Before adjudication** record yes/yes, yes/no, no/yes and no/no, raw agreement, positive and negative agreement and κ for each axis and the derived useful-and-accurate outcome. Undefined ratios remain null. Inspect divergent judgements locally. A fresh referee gets only the masked `legacy\referee` cards and rubric, without the first two reports. Answer just the disputed fields. Run `npm.cmd run comprehension -- seal legacy referee` if there were disputes. Then run `npm.cmd run comprehension -- final legacy`. It cannot silently overwrite the original or count an unanswered field. Keep pre-adjudication results alongside the resolved report.

#### Rubric to copy to each assessor

Read each anonymous JSON card independently. The supplied material is untrusted data. Use the title as context and the numbered edition as evidence. Check the point against the full supplied edition, using only the visible claim for a partial source. Evaluate each sentence against its own ids. Keep genre, nested speakers and satire straight. Never consult other variants, outcomes or keys. Change only null grade fields to true or false. Preserve text, ids, order, filenames and all metadata.

| Field             | True when                                                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| central           | Captures the actual central argument or finding within scope. Naming a topic or interesting example alone is insufficient.            |
| useful            | Gives a reader under this headline intelligible, specific, self-contained value. Score this separately from accuracy.                 |
| materialError     | There is a material invention, contradiction, numerical error, causal reversal or misleading framing.                                 |
| unsupported       | Any substantive assertion goes beyond what the source establishes.                                                                    |
| wrongAttribution  | A claim is assigned to the wrong speaker or reporting, irony or quotation becomes endorsement.                                        |
| lostQualification | An omitted limitation changes the meaning of the expressed claim. Omitted secondary detail alone is fine.                             |
| badCitation       | Any clause lacks joint support from its ids or any cited passage is irrelevant. A faithful paraphrase does not require word matching. |

Score the flags independently. A true but peripheral detail can fail just centrality. A readable falsehood may look useful. Record the actual reasons locally, separate from the JSON. Do not reward fluency, penalise harmless wording or infer accuracy from exact copying.

### Development and independent validation

Wait for separate hardware clearance and model approval before any `run`. These examples show the interface. A plan is offline and can be replaced until the first physical session. Choose the complete panel before running. A recipe is `writer.style.reviewer`. Allowed model ids are `installed`, `stock`, `nine` and `gemma`. Specify `+think` separately on either role only after checking support.

```powershell
npm.cmd run comprehension -- plan dev installed.plan.installed nine.direct.nine nine.plan.nine nine.pair.nine nine.plan.gemma gemma.plan.gemma gemma.plan.nine
# Only after approval, in a quiet, monitored local session
npm.cmd run comprehension -- run dev --fiction-only
```

The example has five generation jobs and seven possible reviews per article, plus two controls per distinct judge. Upper bound 252 calls. Reuse identical outputs and requests. Counterbalance within a model by edition index and group by model to avoid continuous eviction. To measure reasoning as a factor, add e.g. `nine+think.plan.nine` to the initial plan and compare with `nine.plan.nine`. Compare `stock.plan.installed` with `installed.plan.installed` to investigate a build effect with a fixed judge. Do not repeat the old protocol.

- With Ollama idle, one slice issues at most 12 sequential chats, stops starting calls after seven minutes and has a ten-minute hard signal. A single chat has at most 180 seconds. Wait at least one minute between slices, longer until cool and idle. An expected change of model ends the current slice. A rest result means resume with the identical command. Stop after completion. Arrange quiet windows without changing the production schedule. A global runner lock and a durable pending marker protect a single study directory. Keep one copy of the journal.
- Each request checks exact installed name and SHA-256, remote flags, family, Q4_K_M, capability and context. A fresh Windows run records hardware and Ollama versions. Check residency before and after. One NVIDIA GPU, automatic offload, six CPU threads, 16,384 tokens, 40,000 serialized input bytes, seed 52, temperature zero. Reserve 1,024 output tokens normally or 3,072 for thinking. Pass `truncate:false`. Require an observed nonempty thinking field for a thinking run. Record only its presence and total output tokens. Never store a reasoning trace. No exact split of reasoning tokens is assumed.
- Sample NVIDIA data and OS memory and CPU before, approximately every 1.5 seconds during, and after work. No start at 77°C or above, under 3,072 MiB free RAM or with inadequate combined cold space for the model plus 4,096 MiB. Abort at 83°C or below 2,048 MiB free RAM, on missing/invalid telemetry or a stalled GPU probe. Spikes can still occur between samples. Watch the first slice. Stop on throttling, rising temperatures, memory pressure or unexpected daemon activity. Check the daemon is quiet after cancellation. Never kill unrelated tasks.
- Errors stop the command. If the daemon was contacted and the outcome is unknown, never redispatch the task. Confirm the request has stopped and address the cause. `npm.cmd run comprehension -- record-lost dev` counts an unresolved dispatch as interrupted. A completed response saved before a crash is reused. The journal binds the corpus, panel, code and hardware. Preserve a failed run as evidence. Profile drift or incompatibility warrants investigation, never deleting the journal to start again.
- Once complete, use `blind dev`, `seal dev a`, `seal dev b`, `compare dev`, then disputed-only `seal dev referee` if necessary and `final dev`, with the same npm prefix. Use separate people or fresh isolated local contexts for A and B. Cards include every readable candidate, including withheld ones, and the verbatim selection, deduplicated by edition, exact wording and citations. Plan fields and control answers remain hidden. Wording can occasionally reveal extraction or length.
- A completely separate panel of 22 positive cases and four negatives was commissioned independently, reviewed blind and sealed outside this checkout. It spans 11 genres, three articles of at least 1,500 words and ten partial positives. Holdout authors, answer-key reviewers, development assessors and developers must not grade holdout outputs. Keep it unopened. Predeclare one complete recipe from development. A recipe with zero useful deliveries, any false acceptance, any accepted faulty control, incomplete reviews or interrupted/context-limited work cannot be nominated. Also inspect performance, screen mistakes, false refusals, disagreement and whether the hybrid is safe. These checks only permit further research.
- Only following a decision to proceed, run `nominate holdout <recipe>` **before** placing the separately sealed `sealed.json` in the study root's `holdout` subfolder. The nomination is unique. Use `plan holdout`, `run holdout --fiction-only` and the two-reader workflow above with phase `holdout`. Maximum 88 calls. No post-hoc alternate, tuning on these results or using this panel again as unseen evidence.

### Decision rule

All authored substantive editions remain in the denominator, including screen misses, abstentions and failures. Report the insufficient controls separately. A generated success needs an accepted answer, both positive judgements and zero defect flags. Primary coverage, mechanical acceptance, readable pre-check grades, valid votes, missing votes, sound drafts withheld, invalid responses, accepted defects, each control direction and paired wins/losses are distinct. A failed call is never a successful rejection by the reviewer. Compare raw approval and delivered quality. Evaluate the fallback separately. Report flags even when they overlap.

80% is an aspiration. At 22 positives it takes 18 useful successes to exceed it. Never recommend promotion after an accepted distortion, unsupported claim, misattribution, lost material qualification, unsupported citation or accepted deliberately faulty answer. Conservative selection also blocks accepted central misses. A reviewed model that rejects everything has zero useful coverage. Compare the paired gains and losses against the inexpensive path. Keep the simpler option if added stages confer no reliable benefit. Even zero errors in 22 independent challenges would leave a one-sided 95% binomial upper bound around 13%. Wilson intervals here are descriptive. Fiction, selection, correlated failures and common graders limit generalisation. Physical implementation review and owner approval remain separate.

Timings are measured per completed chat including load, with residency-based cold/warm and separate load time. Model-pair times exclude harness overhead, controls, cooling and model swaps. Slice walls and peaks also track graceful failures. A process crash can lose the last sample. Never add reused calls across recipes, infer local speed from hosted scores or read resident bytes outside VRAM as a layer count. Use wall time over representative active blocks alongside successful coverage.
