import { reviewExplanation } from "../../shared/essence-review";
import { qwenEssenceEngine } from "../../shared/summary";
import {
  memo,
  useEffect,
  useRef,
  type PointerEvent as ReactPointer,
} from "react";
import type { StageSummary } from "../../shared/summary";
import { readableLabel } from "../../shared/edition";
import { dateLabel, status, type Collection } from "../data/model";
import type { Row } from "../data/search";
import { readerUrl } from "../navigation";
import { WordCount } from "./InboxRow";

export type Flag = "saved" | "archived";
export type EntryAction = (row: Row, field?: Flag, value?: boolean) => void;
type Touch = {
  id: number;
  x: number;
  y: number;
  distance: number;
  timer: number;
};

export const FeedEntry = memo(function FeedEntry({
  row,
  selected,
  brief,
  essence,
  fresh,
  collection,
  showLength,
  returnHeight,
  action,
}: {
  row: Row;
  selected?: boolean;
  brief: boolean;
  essence?: StageSummary;
  fresh?: boolean;
  collection: Collection;
  showLength: boolean;
  returnHeight?: number;
  action: EntryAction;
}) {
  const { a, s } = row;
  const date = dateLabel(a);
  const touch = useRef<Touch | undefined>(undefined);
  const ignore = useRef(0);
  useEffect(() => () => clearTimeout(touch.current?.timer), []);
  function reset(el: HTMLElement) {
    clearTimeout(touch.current?.timer);
    touch.current = undefined;
    el.style.removeProperty("--slide");
    delete el.dataset.swipe;
  }
  function begin(event: ReactPointer) {
    const el = event.currentTarget as HTMLElement;
    reset(el);
    ignore.current = 0;
    if (
      event.pointerType !== "touch" ||
      !event.isPrimary ||
      event.clientX < 28 ||
      event.clientX > innerWidth - 28 ||
      (event.target as Element).closest("button")
    )
      return;
    touch.current = {
      x: event.clientX,
      y: event.clientY,
      id: event.pointerId,
      distance: 0,
      timer: window.setTimeout(() => {
        reset(el);
        ignore.current = performance.now() + 850;
        action(row);
      }, 550),
    };
  }
  function move(event: ReactPointer) {
    const t = touch.current;
    if (!t || t.id !== event.pointerId) return;
    const dx = event.clientX - t.x,
      dy = Math.abs(event.clientY - t.y);
    if (Math.abs(dx) + dy < 9 && !t.distance) return;
    clearTimeout(t.timer);
    const el = event.currentTarget as HTMLElement;
    if (dy > Math.max(12, Math.abs(dx) * 0.55)) return reset(el);
    if (Math.abs(dx) < 14 && !t.distance) return;
    t.distance = dx;
    el.dataset.swipe = dx > 0 ? "save" : "archive";
    el.style.setProperty("--slide", Math.min(112, Math.max(-112, dx)) + "px");
  }
  function end(event: ReactPointer) {
    const t = touch.current,
      el = event.currentTarget as HTMLElement;
    reset(el);
    if (!t || !t.distance || t.id !== event.pointerId) return;
    ignore.current = performance.now() + 500;
    const dx = event.clientX - t.x;
    if (
      Math.abs(dx) >= Math.min(100, Math.max(72, el.clientWidth * 0.23)) &&
      Math.abs(dx) > Math.abs(event.clientY - t.y) * 2
    )
      action(row, dx > 0 ? "saved" : "archived", true);
  }
  const showScope =
    essence &&
    (essence.recovered ||
      essence.pasted ||
      essence.newsletter ||
      essence.coverage !== "complete");
  return (
    <article
      className={"article-row feed-entry" + (s.opened ? " seen" : "")}
      data-article-id={a.id}
      data-new-essence={fresh && essence ? "true" : undefined}
      style={returnHeight ? { minHeight: returnHeight } : undefined}
      onPointerDown={begin}
      onPointerMove={move}
      onPointerUp={end}
      onTouchEnd={(event) => {
        // A hold has already opened actions. Lifting that finger must not
        // synthesise a tap on a newly appeared Archive button or backdrop.
        if (event.cancelable && document.querySelector("dialog[open]"))
          event.preventDefault();
      }}
      onPointerCancel={(e) => reset(e.currentTarget)}
      onContextMenu={(e) => {
        if (touch.current || performance.now() < ignore.current)
          e.preventDefault();
      }}
      onClickCapture={(e) => {
        if (performance.now() < ignore.current) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
          e.preventDefault();
          action(row);
        }
      }}
    >
      <div className="entry-body">
        <a
          id={"row-" + a.id}
          className="row-link"
          aria-current={selected ? "true" : undefined}
          href={readerUrl(collection, a.id, brief ? "brief" : "essence", true)}
        >
          <h2>{a.title}</h2>
          {essence && (
            <p className="inbox-essence">
              {fresh && <small className="fresh-line">New Essence</small>}
              {essence.engine.startsWith("simulation/") && (
                <small>Simulated · </small>
              )}
              {essence.advisory && (
                <small
                  title={reviewExplanation(essence.reviewIssues) || undefined}
                >
                  {essence.recovered ||
                  essence.newsletter ||
                  essence.engine === qwenEssenceEngine
                    ? "Unverified"
                    : "Uncertain source review"}{" "}
                  ·{" "}
                </small>
              )}
              {showScope && (
                <small>
                  {essence.recovered
                    ? essence.recovered === "publisher"
                      ? "From publisher feed"
                      : "From feed description"
                    : essence.newsletter
                      ? "From email"
                      : essence.pasted
                        ? "From pasted text"
                        : essence.descriptionOnly
                          ? "From feed description"
                          : essence.coverage === "excerpt" && !a.subscriberOnly
                            ? "Excerpt summary"
                            : readableLabel(
                                {
                                  coverage: essence.coverage,
                                  subscriberOnly: a.subscriberOnly,
                                },
                                true,
                              )}{" "}
                  ·{" "}
                </small>
              )}
              {essence.paragraphs[0]}
            </p>
          )}
          <span className="sr-only">
            {a.publication} · {status(s)}
            {s.saved ? ", Saved" : ""}
            {s.archived ? ", Archived" : ""}
          </span>
          {showLength && (
            <div className="entry-length">
              <WordCount a={a} />
            </div>
          )}
        </a>
        <div className="row-top">
          <span aria-hidden="true">{a.publication}</span>
          <button
            className="entry-actions"
            aria-label={date + " · Actions for " + a.title}
            title="Article actions"
            aria-haspopup="dialog"
            onClick={() => action(row)}
          >
            <time dateTime={a.published ?? a.received}>{date}</time>
          </button>
        </div>
      </div>
    </article>
  );
});
