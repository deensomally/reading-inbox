import { reviewExplanation } from "../../shared/essence-review";
import {
  depthEnabled,
  type ReadingPreferences,
} from "../../shared/reading-preferences";
import {
  betaEngine,
  qwenEssenceEngine,
  summaryDepths,
  type Depth,
  type DepthIntent,
  type StageSummary,
} from "../../shared/summary";
import type { ReaderPath } from "../data/reader-path";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Copy,
  Feather,
  Layers2,
  RotateCcw,
  Share2,
} from "lucide-react";
import {
  bodyText,
  dateLabel,
  stageInfo,
  stages,
  type Article,
  type ReadingState,
  type Stage,
} from "../data/model";
import { requestSummary } from "../data/store";
import { useLibrary } from "../data/library-context";
import { ServiceError } from "../data/connection";
import {
  originalText,
  type OriginalCheck,
  type PublisherCheckIssue,
} from "../../shared/original";
import { debianNotice, debianReview } from "../../shared/reviewed-article";
import { ArticleBody, Discussion, PublisherLink } from "./ArticleBody";
import { ManualCopy } from "./Dialogs";
import { editionLabel, readableEdition } from "../../shared/edition";
import { publisherPassagesOnly, verbatimPassage } from "../data/verbatim";

interface Props {
  depths: ReadingPreferences;
  a: Article;
  path: ReaderPath;
  adaptive: boolean;
  older?: Depth[];
  sharedReadings?: boolean;
  intent?: DepthIntent;
  liveSummary?: (
    article: Article,
    stage: Exclude<Stage, "original">,
    offline: boolean,
    intent?: DepthIntent,
    openedAt?: number,
  ) => Promise<import("../../shared/summary").StageSummary>;
  offline: boolean;
  checkOriginal?: (id: string) => Promise<OriginalCheck | undefined>;
  state: ReadingState;
  stage?: Stage;
  onStage: (s: Stage, intent?: DepthIntent) => void;
  onBack: () => void;
  notify: (message: string) => void;
}
type Result = {
  revision: string;
  depth: Stage;
  articleId: string;
  coverage: Article["coverage"];
} & (
  | {
      paragraphs: string[];
      evidence?: number[][];
      engine?: string;
      advisory?: boolean;
      reviewIssues?: StageSummary["reviewIssues"];
      sampled?: boolean;
    }
  | { error: string; code?: string; fallback?: StageSummary }
);
export function DepthMark({ n }: { n: number }) {
  return n === 3 ? (
    <BookOpen aria-hidden="true" />
  ) : (
    <span className="depth-mark" aria-hidden="true">
      {Array.from({ length: n + 1 }, (_, i) => (
        <i key={i} />
      ))}
    </span>
  );
}
export function Reader({
  a: current,
  depths,
  sharedReadings,
  path,
  adaptive,
  older,
  intent: routeIntent,
  liveSummary,
  offline,
  checkOriginal,
  state,
  stage,
  onStage,
  onBack,
  notify,
}: Props) {
  const db = useLibrary();
  const [edition, setEdition] = useState(current);
  const hold =
    !!current.library &&
    stage === "original" &&
    current.id === edition.id &&
    current.bodyHash !== edition.bodyHash &&
    current.coverage === edition.coverage &&
    current.license === edition.license &&
    current.subscriberOnly === edition.subscriberOnly &&
    current.reason === edition.reason &&
    current.pageUrl === edition.pageUrl &&
    !!current.document === !!edition.document &&
    readableEdition(current) &&
    readableEdition(edition) &&
    current.permissions.copy === edition.permissions.copy;
  if (!hold && edition.bodyHash !== current.bodyHash) setEdition(current);
  const a = hold ? edition : current,
    live = !!a.library;
  const publisherMode = live && publisherPassagesOnly;
  // The reader is keyed by article and stage. Keep the interval of that
  // navigation across asynchronous original checks and session renewal.
  const clock =
    stage === "brief" || stage === "understanding"
      ? depths[stage].clock
      : undefined;
  const [openedAt] = useState(clock);
  // If a device reconnects after a complete off/on interval, reopen only
  // a valid cache. A new generation requires fresh navigation.
  const intent = openedAt === clock ? routeIntent : "cached";
  const [response, setResult] = useState<Result>();
  const result =
    response?.articleId === a.id &&
    response.revision === a.bodyHash &&
    response.coverage === a.coverage &&
    response.depth === stage &&
    (!live || a.permissions.summarise || "error" in response)
      ? response
      : undefined;
  const [attempt, retry] = useState(0);
  const [manual, setManual] = useState<{ value: string; revision?: string }>();
  if (
    manual?.revision &&
    (manual.revision !== current.bodyHash || !current.permissions.copy)
  )
    setManual(undefined);
  const pane = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const restored = useRef(false);
  const restoredTop = useRef<number | undefined>(undefined);
  const original = stage === "original";
  const allowed = live
    ? readableEdition(a)
    : a.permissions.display && a.coverage !== "missing";
  const [pageCheck, setPageCheck] = useState<
    "checking" | PublisherCheckIssue
  >();
  const [pageAttempt, retryPage] = useState(0);
  useEffect(() => {
    if (!original || !current.checkPage || !checkOriginal || offline) return;
    let visible = true;
    setPageCheck("checking");
    void checkOriginal(current.sourceKey).then(
      (result) => {
        if (visible) setPageCheck(result?.issue);
      },
      () => {
        if (visible)
          setPageCheck({
            message: "The local service could not check the publisher.",
          });
      },
    );
    return () => {
      visible = false;
    };
  }, [
    original,
    offline,
    current.checkPage,
    current.sourceKey,
    checkOriginal,
    pageAttempt,
  ]);
  const ready = original || !allowed || publisherMode || !!result;
  const coverageLabel = editionLabel(a);
  const preparing = adaptive && !!stage && !original && !result;
  const fallback =
    result && "error" in result && a.permissions.summarise && allowed
      ? result.fallback
      : undefined;
  const passage =
    live &&
    allowed &&
    !original &&
    !fallback &&
    (publisherMode || preparing || (result && "error" in result))
      ? verbatimPassage(a)
      : undefined;
  const available = stages.filter(
    (s) =>
      s === "original" ||
      (depthEnabled(depths, s) && (path.supported.includes(s) || s === stage)),
  );
  // The path belongs to the newest edition. Do not offer its readings
  // alongside a previous edition still held open for reading.
  const readingOptions: readonly Stage[] = hold
    ? ["original"]
    : publisherMode && allowed
      ? ["brief", "original"]
      : available.filter(
          (s) =>
            s === "original" || path.recommended.includes(s) || s === stage,
        );
  // A fresh laptop may have accepted readings outside the recommended
  // path. Never probe a restricted source or ask the service to infer here.
  useEffect(() => {
    if (
      !stage ||
      hold ||
      offline ||
      !liveSummary ||
      !allowed ||
      !a.permissions.summarise ||
      !adaptive ||
      a.needsInferenceCheck
    )
      return;
    for (const d of summaryDepths) {
      if (
        d !== stage &&
        (sharedReadings || !path.supported.includes(d)) &&
        !path.recommended.includes(d) &&
        depthEnabled(depths, d)
      )
        void liveSummary(a, d, false, "cached").catch(() => {
          /* No prior reading for this depth. */
        });
    }
  }, [
    sharedReadings,
    hold,
    liveSummary,
    a,
    adaptive,
    path,
    stage,
    offline,
    allowed,
    depths,
  ]);
  const activeOption = publisherMode && !original ? "brief" : stage;
  const optionName = (s: Stage) =>
    publisherMode && s !== "original" ? "Passage" : stageInfo[s][0];
  const index = stage ? readingOptions.indexOf(stage) : -1;
  const next = stage && available[available.indexOf(stage) + 1];
  const extra =
    !!next && next !== "original" && !path.recommended.includes(next);
  const handoff =
    original &&
    !!a.publisher &&
    (!allowed ||
      (live && (a.coverage !== "complete" || (!hold && !!path.limitation))));
  const summary =
    !publisherMode && result && "paragraphs" in result ? result : undefined;
  const paragraphs = summary?.paragraphs;
  const unverified = summary?.engine === qwenEssenceEngine && summary.advisory;
  const sourceNote = !allowed
    ? a.subscriberOnly
      ? undefined
      : a.reason
    : !live && a.coverage === "excerpt"
      ? a.reason
      : !hold && !older?.length
        ? path.limitation
        : undefined;
  const limitations = a.document?.limitations.length
    ? a.document.limitations
    : a.coverage === "unverified" && a.reason
      ? [a.reason]
      : undefined;
  useEffect(() => {
    if (!stage) return;
    let active = true;
    const redirected = live && stage === "essence" && intent === "cached";
    if (!redirected) void db.markRead(a.id, "opened");
    if (original || !allowed || publisherMode) {
      if (!redirected)
        void db.viewed(
          a.id,
          stage,
          original && allowed && a.coverage === "complete",
        );
    } else {
      const work = live
        ? liveSummary
          ? liveSummary(a, stage, offline, intent, clock)
          : Promise.reject(Error("Reconnect to the feed service."))
        : requestSummary(a, stage).then((paragraphs) => ({ paragraphs }));
      void work
        .then((summary) => {
          if (active) {
            setResult({
              ...summary,
              depth: stage,
              revision: a.bodyHash,
              articleId: a.id,
              coverage: a.coverage,
            });
            if (!redirected) void db.viewed(a.id, stage, true);
          }
        })
        .catch(async (e: unknown) => {
          // A headline often opens Brief first. If that draft failed, keep
          // a current local Essence in view without starting another job.
          const cached =
            active &&
            live &&
            liveSummary &&
            stage === "brief" &&
            e instanceof ServiceError &&
            [
              "invalid_review",
              "unsupported_claim",
              "invalid_summary",
              "source_limit",
            ].includes(e.code)
              ? await liveSummary(a, "essence", offline, "cached").catch(
                  () => undefined,
                )
              : undefined;
          if (active)
            setResult({
              fallback:
                cached?.engine === qwenEssenceEngine ? cached : undefined,
              revision: a.bodyHash,
              depth: stage,
              coverage: a.coverage,
              articleId: a.id,
              code: e instanceof ServiceError ? e.code : undefined,
              error:
                e instanceof Error
                  ? e.message
                  : "The local summary could not be loaded.",
            });
        });
    }
    return () => {
      active = false;
    };
  }, [
    a,
    stage,
    original,
    allowed,
    attempt,
    live,
    liveSummary,
    clock,
    offline,
    db,
    publisherMode,
    intent,
  ]);
  useLayoutEffect(() => {
    if (stage) heading.current?.focus({ preventScroll: true });
  }, [stage]);
  useEffect(() => {
    if (!stage || !ready) return;
    let active = true;
    Promise.all([
      db.positions.get(a.id + "/" + stage),
      document.fonts.ready,
    ]).then(([position]) => {
      if (active && pane.current) {
        const remote = position?.remote;
        const paper = pane.current;
        const transferred = remote?.revision === a.bodyHash;
        paper.scrollTop = transferred
          ? remote.fraction === undefined
            ? remote.top
            : remote.fraction * (paper.scrollHeight - paper.clientHeight)
          : (position?.top ?? 0);
        // A programmatic restore must not echo a second device's position.
        restoredTop.current = paper.scrollTop;
        restored.current = true;
      }
    });
    return () => {
      active = false;
      restored.current = false;
    };
  }, [a.id, a.bodyHash, stage, ready, db]);
  async function copy(text: string, label: string, revision?: string) {
    try {
      await navigator.clipboard.writeText(text);
      notify(label + " copied");
    } catch {
      setManual({ value: text, revision });
    }
  }
  async function share() {
    if (!a.publisher) return;
    const url = new URL(a.publisher, location.href).href;
    if (navigator.share) {
      try {
        await navigator.share({ title: a.title, url });
        return;
      } catch (e) {
        if (e instanceof Error && e.name === "AbortError") return;
      }
    }
    await copy(url, "Publisher link");
  }
  async function confirmCopy() {
    if (a.pageUrl && checkOriginal && navigator.onLine) {
      let revision: string | undefined;
      try {
        const result = await checkOriginal(a.sourceKey);
        revision = result?.revision;
        setPageCheck(result?.issue);
      } catch (err) {
        if (!(err instanceof ServiceError && err.status === 0)) throw err;
      }
      if (revision && revision !== a.bodyHash)
        throw Error("The publisher edition changed. Review it before copying.");
    }
    const latest = await db.articles.get(a.id);
    if (
      !latest?.permissions.copy ||
      !latest.permissions.display ||
      latest.bodyHash !== a.bodyHash
    )
      throw Error(
        "The article changed. Check the current edition before copying.",
      );
  }
  async function copyBody() {
    const text = a.document
      ? originalText(a.document.nodes)
      : bodyText(a.blocks);
    const attribution =
      a.license === debianReview.license
        ? debianNotice.replace(debianReview.author, a.author ?? a.publication) +
          "\n" +
          a.publisher +
          "\n\n"
        : live
          ? [a.author, a.publication, a.publisher, a.license]
              .filter(Boolean)
              .join(" · ") + "\n\n"
          : "";
    const value = attribution + text;
    const label =
      a.coverage === "complete"
        ? "Article"
        : a.coverage === "excerpt"
          ? "Excerpt"
          : "Text";
    if (!live) {
      await copy(value, label, a.bodyHash);
      return;
    }
    const confirmed = confirmCopy();
    try {
      if (
        a.pageUrl &&
        typeof ClipboardItem !== "undefined" &&
        navigator.clipboard?.write
      ) {
        // Submit the copy gesture immediately. Release the bytes only after the revision check.
        const bytes = confirmed.then(
          () => new Blob([value], { type: "text/plain" }),
        );
        void bytes.catch(() => {}); // A denied clipboard may reject before requesting the item.
        try {
          await navigator.clipboard.write([
            new ClipboardItem({ "text/plain": bytes }),
          ]);
          notify(label + " copied");
        } catch {
          await confirmed;
          setManual({ value, revision: a.bodyHash });
        }
      } else {
        await confirmed;
        await copy(value, label, a.bodyHash);
      }
    } catch (err) {
      notify(
        err instanceof Error
          ? err.message
          : "Could not confirm this article for copying.",
      );
    }
  }
  async function toggle(flag: "saved" | "archived") {
    try {
      await db.changeFlag(a.id, flag);
      notify(
        flag === "saved"
          ? state.saved
            ? "Removed from Saved"
            : "Added to Saved"
          : state.archived
            ? "Restored to Inbox"
            : "Moved to Archive",
      );
    } catch {
      notify("This change could not be saved on this device.");
    }
  }
  const fullCopy =
    a.coverage === "complete"
      ? "Copy full article text"
      : a.coverage === "unverified"
        ? "Copy available text"
        : "Copy excerpt";
  return (
    <section
      className={"desk" + (stage ? " is-open" : " is-preview")}
      aria-label="Reading desk"
    >
      <header className="desk-bar">
        {stage ? (
          <button className="plain back" onClick={onBack}>
            <ArrowLeft />{" "}
            <span>
              Back<span className="action-label"> to list</span>
            </span>
          </button>
        ) : (
          <span className="desk-name">
            <BookOpen /> Reading desk
          </span>
        )}
        <div className="desk-actions">
          <button
            className={"plain" + (state.saved ? " flagged" : "")}
            onClick={() => void toggle("saved")}
            aria-pressed={state.saved}
            title={state.saved ? "Saved" : "Save"}
          >
            <Bookmark fill={state.saved ? "currentColor" : "none"} />
            <span className="action-label">
              {state.saved ? "Saved" : "Save"}
            </span>
          </button>
          <button
            className="plain"
            title={state.archived ? "Restore" : "Archive"}
            onClick={() => void toggle("archived")}
          >
            {state.archived ? <ArchiveRestore /> : <Archive />}
            <span className="action-label">
              {state.archived ? "Restore" : "Archive"}
            </span>
          </button>
        </div>
      </header>
      <div
        className="paper-scroll"
        ref={pane}
        onScroll={(e) => {
          const paper = e.currentTarget;
          if (
            !stage ||
            !restored.current ||
            restoredTop.current === paper.scrollTop
          )
            return;
          restoredTop.current = undefined;
          const height = paper.scrollHeight - paper.clientHeight;
          const top = Math.min(height, Math.max(0, paper.scrollTop));
          void db.rememberPosition(
            a.id + "/" + stage,
            top,
            live ? a.bodyHash : undefined,
            live && height > 0 ? top / height : undefined,
          );
        }}
      >
        <article className="paper">
          <header className="article-heading">
            <div className="publication">
              <span className="pub-rule" />
              {a.publication}
            </div>
            <h1
              ref={heading}
              tabIndex={-1}
              aria-describedby={
                stage
                  ? paragraphs
                    ? "stage-name stage-source"
                    : "stage-name"
                  : undefined
              }
            >
              {a.title}
            </h1>
            <div className="byline">
              {a.author && (
                <>
                  <span>
                    By <strong>{a.author}</strong>
                  </span>
                  <span aria-hidden="true">·</span>
                </>
              )}
              <span>{dateLabel(a, true)}</span>
              {live && offline && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="offline">Offline</span>
                </>
              )}
            </div>
          </header>
          {hold && (
            <p role="status" className="notice">
              An updated edition is available.{" "}
              <button
                className="text-action"
                onClick={() => setEdition(current)}
              >
                Read updated edition
              </button>
            </p>
          )}
          {!stage ? (
            live ? (
              <div className="depth-intro">
                <div className="section-label">Publisher edition</div>
                <h2>{coverageLabel}</h2>
                <p>{a.reason}</p>
                {a.checkPage && !a.pageUrl && (
                  <p>
                    Open Original while connected to check the eligible
                    publisher page.
                  </p>
                )}
                <button
                  className="secondary"
                  onClick={() => onStage("original")}
                >
                  <BookOpen /> Read original
                </button>
              </div>
            ) : (
              <>
                <div className="depth-intro">
                  <div className="section-label">
                    <Layers2 /> Reading depth
                  </div>
                  <h2>Where would you like to start?</h2>
                </div>
                <div className="depth-options">
                  {stages.map((s, i) => (
                    <button
                      key={s}
                      className="depth-option"
                      onClick={() => onStage(s)}
                    >
                      <span className="depth-tile">
                        <DepthMark n={i} />
                      </span>
                      <span>
                        <strong>{stageInfo[s][0]}</strong>
                        <small>{stageInfo[s][1]}</small>
                      </span>
                      <ArrowRight />
                    </button>
                  ))}
                </div>
              </>
            )
          ) : (
            <>
              {readingOptions.length > 1 && (
                <nav
                  className="depth-nav"
                  aria-label={
                    publisherMode
                      ? "Publisher reading options"
                      : "Reading depth"
                  }
                >
                  {readingOptions.map((s) => (
                    <button
                      key={s}
                      aria-current={s === activeOption ? "step" : undefined}
                      onClick={() => {
                        if (s !== activeOption) onStage(s);
                      }}
                    >
                      {optionName(s)}
                    </button>
                  ))}
                </nav>
              )}
              <section
                className={
                  "stage-content" + (original ? " source-content" : "")
                }
                aria-label={optionName(stage)}
              >
                <h2
                  id="stage-name"
                  className={original ? "source-heading" : "sr-only"}
                >
                  {original && live
                    ? coverageLabel
                    : !allowed
                      ? "Article text unavailable"
                      : original && a.coverage === "excerpt"
                        ? "Original excerpt"
                        : optionName(stage)}
                </h2>
                {original && sourceNote && (
                  <span className="source-note">{sourceNote}</span>
                )}
                {original && current.checkPage && offline && (
                  <p className="page-status">
                    Reconnect to check the publisher page.
                  </p>
                )}
                {original && current.checkPage && !offline && pageCheck && (
                  <div className="page-status">
                    <span role="status">
                      {pageCheck === "checking" ? (
                        "Checking the publisher edition…"
                      ) : (
                        <>
                          {pageCheck.message}{" "}
                          {a.pageUrl &&
                            allowed &&
                            "Showing the last retained publisher edition. "}
                          {pageCheck.retryAt &&
                            "Retry after " +
                              new Date(pageCheck.retryAt).toLocaleString() +
                              "."}
                        </>
                      )}
                    </span>
                    {pageCheck !== "checking" && (
                      <button
                        className="text-action"
                        onClick={() => retryPage((n) => n + 1)}
                      >
                        Retry publisher check <RotateCcw />
                      </button>
                    )}
                  </div>
                )}
                {!original && paragraphs && (
                  <div className="reading-credit">
                    <span id="stage-source">
                      {!live
                        ? "AI summary · Demo"
                        : summary?.engine?.startsWith("simulation/")
                          ? "AI summary · Simulated"
                          : summary?.engine === betaEngine
                            ? "AI summary · Personal beta"
                            : "AI summary"}
                    </span>
                    <span className="edition-label">
                      {a.subscriberOnly
                        ? "Summary of the public preview. Subscriber-only article."
                        : a.coverage === "excerpt"
                          ? "Summary of the available excerpt."
                          : a.coverage === "unverified"
                            ? "Source completeness is unverified."
                            : live
                              ? coverageLabel
                              : null}
                    </span>
                  </div>
                )}
                {!original && live && !paragraphs && (
                  <p className="edition-label">{coverageLabel}</p>
                )}
                {!allowed ? null : original ? (
                  <>
                    <ArticleBody a={a} />
                    {live && (a.license || limitations || a.pageUrl) && (
                      <details className="discussion">
                        <summary>
                          <ChevronRight />
                          {a.license ? "Source and licence" : "Source details"}
                        </summary>
                        <div>
                          {limitations?.map((note) => (
                            <p key={note}>{note}</p>
                          ))}
                          {a.pageUrl && (
                            <p>
                              Publisher page checked{" "}
                              {a.pageCheckedAt &&
                                new Date(a.pageCheckedAt).toLocaleDateString()}
                              .{" "}
                              <a
                                href={a.pageUrl}
                                rel="noreferrer"
                                target="_blank"
                              >
                                View source edition
                              </a>
                            </p>
                          )}
                          {a.license === debianReview.license && (
                            <p>
                              {debianNotice.replace(
                                debianReview.author,
                                a.author ?? a.publication,
                              )}
                            </p>
                          )}
                          {a.license && (
                            <a
                              href={a.license}
                              target="_blank"
                              rel="noreferrer"
                            >
                              Publisher licence
                            </a>
                          )}
                        </div>
                      </details>
                    )}
                    <Discussion a={a} />
                  </>
                ) : paragraphs ? (
                  <div className="summary-text" aria-live="polite">
                    {summary?.advisory && (
                      <p className="notice">
                        {unverified
                          ? "Unverified Essence. " +
                            (reviewExplanation(summary.reviewIssues) ||
                              (summary.sampled
                                ? "Based on selected passages. Check the original for context."
                                : "Qwen could not confirm every claim or citation."))
                          : "Source review was uncertain. Compare this answer with the supporting passages."}
                      </p>
                    )}
                    {paragraphs.map((p, i) => (
                      <p key={i}>{p}</p>
                    ))}
                    {live &&
                      !unverified &&
                      summary?.engine?.startsWith("ollama/qwen35-4b/") && (
                        <div className="review-note">
                          Local Qwen checked its own summary.
                        </div>
                      )}
                    {live && summary?.evidence && (
                      <details className="discussion">
                        <summary>
                          <ChevronRight />
                          {unverified
                            ? "Referenced passages"
                            : "Supporting passages"}
                        </summary>
                        <div>
                          {summary.evidence.map((ids, index) => (
                            <div key={index}>
                              {paragraphs.length > 1 && (
                                <strong>Paragraph {index + 1}</strong>
                              )}
                              {[...new Set(ids)].map((id) => (
                                <p key={id}>
                                  <strong>Passage {id}</strong>{" "}
                                  {bodyText(a.blocks.slice(id - 1, id))}
                                </p>
                              ))}
                            </div>
                          ))}
                        </div>
                      </details>
                    )}
                  </div>
                ) : publisherMode ||
                  preparing ||
                  (result && "error" in result) ? (
                  <div
                    className="publisher-passage"
                    role={publisherMode || preparing ? undefined : "status"}
                  >
                    {preparing && (
                      <p role="status" className="loading">
                        {intent === "cached"
                          ? "Opening the cached summary…"
                          : "Preparing " + optionName(stage) + "…"}
                      </p>
                    )}
                    {fallback && (
                      <>
                        <strong>
                          Brief unavailable ·{" "}
                          {fallback.advisory
                            ? "Unverified Essence"
                            : "Saved Essence"}
                        </strong>
                        <p>{fallback.paragraphs[0]}</p>
                        <button
                          className="text-action"
                          onClick={() => onStage("essence", "cached")}
                        >
                          Open Essence
                        </button>
                      </>
                    )}
                    {!publisherMode &&
                      !fallback &&
                      result &&
                      "error" in result && (
                        <>
                          <strong>Summary unavailable</strong>
                          <p>{result.error}</p>
                        </>
                      )}
                    {live &&
                      stage === "essence" &&
                      intent === "cached" &&
                      !offline &&
                      result &&
                      "error" in result &&
                      result.code === "cache_miss" &&
                      a.permissions.summarise && (
                        <button
                          className="text-action"
                          onClick={() => {
                            setResult(undefined);
                            onStage("essence");
                          }}
                        >
                          Prepare Essence
                        </button>
                      )}
                    {publisherMode && !passage && (
                      <p>Open Original to read this edition in context.</p>
                    )}
                    {passage && (
                      <figure className="verbatim">
                        <figcaption>
                          From the original · Verbatim passage
                        </figcaption>
                        <blockquote>{passage.text}</blockquote>
                        <p>
                          <a
                            href={passage.url}
                            rel="noreferrer"
                            target="_blank"
                          >
                            {[
                              ...new Set([
                                passage.attribution,
                                passage.publication,
                              ]),
                            ].join(" · ")}
                          </a>
                          {" · "}
                          {passage.start === passage.end
                            ? "Passage " + passage.start
                            : "Passages " + passage.start + "–" + passage.end}
                          {passage.license && (
                            <>
                              {" · "}
                              <span>{passage.license}</span>
                            </>
                          )}
                        </p>
                      </figure>
                    )}
                    {!publisherMode &&
                      !preparing &&
                      intent !== "cached" &&
                      result &&
                      "error" in result &&
                      ![
                        "depth_disabled",
                        "unsettled",
                        "invalid_usage",
                        "depth_covered",
                        "depth_repeats",
                        "ineligible",
                        "insufficient_evidence",
                        "source_limit",
                      ].includes(result.code ?? "") &&
                      (live ? !offline : a.coverage === "complete") && (
                        <button
                          className="text-action"
                          onClick={() => {
                            setResult(undefined);
                            retry((n) => n + 1);
                          }}
                        >
                          Try again <RotateCcw />
                        </button>
                      )}
                  </div>
                ) : (
                  <p role="status" className="loading">
                    {live
                      ? "Preparing the summary…"
                      : "Preparing the local summary…"}
                  </p>
                )}
              </section>
              <div className="reading-actions">
                {handoff && <PublisherLink a={a} primary />}
                {!original &&
                  !publisherMode &&
                  next &&
                  (!live || next !== "original") && (
                    <button
                      className={extra ? "secondary" : "primary"}
                      title={"Read " + optionName(next)}
                      onClick={() =>
                        onStage(next, adaptive ? "detail" : undefined)
                      }
                    >
                      More detail <ArrowRight />
                    </button>
                  )}
                {!original && (
                  <button
                    className={
                      publisherMode ||
                      (live && readingOptions[index + 1] === "original")
                        ? "primary"
                        : "secondary"
                    }
                    onClick={() => onStage("original")}
                  >
                    <BookOpen /> Read original
                  </button>
                )}
                {!publisherMode && index > 0 && (
                  <button
                    className="plain"
                    onClick={() => onStage(readingOptions[index - 1])}
                  >
                    <ChevronLeft /> Less detail
                  </button>
                )}
                {!publisherMode && index > (live ? 1 : 0) && (
                  <button className="plain" onClick={() => onStage("essence")}>
                    <RotateCcw /> Start again
                  </button>
                )}
              </div>
              {!hold && !!older?.some((d) => d !== stage) && (
                <details className="depth-note">
                  <summary>Previously cached depths</summary>
                  {older
                    .filter((d) => d !== stage)
                    .map((d) => (
                      <button
                        key={d}
                        className="text-action"
                        onClick={() => onStage(d, "cached")}
                      >
                        Read cached {stageInfo[d][0]}
                      </button>
                    ))}
                </details>
              )}
              <div className="utility-actions">
                {paragraphs && (!live || a.permissions.copy) && (
                  <button
                    className="plain"
                    onClick={() =>
                      void (async () => {
                        if (live) {
                          try {
                            await confirmCopy();
                          } catch {
                            notify("Check the current edition before copying.");
                            return;
                          }
                        }
                        await copy(
                          paragraphs.join("\n\n"),
                          "Summary",
                          a.bodyHash,
                        );
                      })()
                    }
                  >
                    <Copy /> Copy summary
                  </button>
                )}
                {allowed && a.permissions.copy && (
                  <button className="plain" onClick={() => void copyBody()}>
                    <Copy /> {fullCopy}
                  </button>
                )}
                {a.publisher && (
                  <button className="plain" onClick={() => void share()}>
                    <Share2 /> Share link
                  </button>
                )}
                {allowed && !handoff && <PublisherLink a={a} />}
              </div>
            </>
          )}
        </article>
        <div className="paper-end" aria-hidden="true">
          <span /> <Feather /> <span />
        </div>
      </div>
      {manual !== undefined && (
        <ManualCopy value={manual.value} onClose={() => setManual(undefined)} />
      )}
    </section>
  );
}
