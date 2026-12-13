import { betaEngine } from "../../shared/summary";
import { memo, useEffect, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { useLibrary } from "../data/library-context";
import { verbatimPassage } from "../data/verbatim";
import { readableLabel } from "../../shared/edition";
import { Archive, Bookmark, BookOpen } from "lucide-react";
import { dateLabel, status, type Collection } from "../data/model";
import type { Row } from "../data/search";
import { readerUrl } from "../navigation";

function InboxPassage({ id, revision }: { id: string; revision: string }) {
  const library = useLibrary();
  const anchor = useRef<HTMLSpanElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!anchor.current) return;
    if (!("IntersectionObserver" in window)) {
      setSeen(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setSeen(true);
        observer.disconnect();
      }
    });
    observer.observe(anchor.current);
    return () => observer.disconnect();
  }, []);
  const passage = useLiveQuery(async () => {
    if (!seen) return;
    const a = await library.articles.get(id);
    if (a?.bodyHash === revision) return verbatimPassage(a);
  }, [library, seen, id, revision]);
  return (
    <span ref={anchor} className="inbox-passage">
      {seen && passage?.revision === revision && (
        <span className="inbox-essence">
          <small>
            Verbatim passage · {passage.coverage} · {passage.attribution}
          </small>
          {passage.text.length <= 320 && <> {passage.text}</>}
        </span>
      )}
    </span>
  );
}

export const InboxRow = memo(function InboxRow({
  row,
  essence,
  selected,
  live,
  collection,
  showLength,
}: {
  row: Row;
  essence?: {
    coverage: string;
    paragraphs: readonly string[];
    engine?: string;
    advisory?: boolean;
  };
  selected: boolean;
  live: boolean;
  collection: Collection;
  showLength: boolean;
}) {
  const { a, s } = row;
  const label =
    live && a.editionCoverage
      ? readableLabel(
          {
            coverage: a.editionCoverage,
            provenance: a.fullSource,
            subscriberOnly: a.subscriberOnly,
          },
          true,
        )
      : essence?.coverage === "excerpt"
        ? "Excerpt"
        : undefined;
  return (
    <div className={"article-row" + (selected ? " selected" : "")}>
      <a
        className="row-link"
        id={"row-" + a.id}
        href={readerUrl(collection, a.id, "brief", live)}
      >
        <div className="row-top">
          <span>{a.publication}</span>
          <time dateTime={a.published ?? a.received}>{dateLabel(a)}</time>
        </div>
        <h2>{a.title}</h2>
        {essence && (
          <p className="inbox-essence">
            <small>
              {essence.engine?.startsWith("ollama/qwen35-4b/")
                ? "AI Essence · Local Qwen"
                : essence.engine === betaEngine
                  ? "AI Essence · Personal beta"
                  : live && essence.engine?.startsWith("simulation/")
                    ? "Simulated Essence"
                    : "Essence"}{" "}
              ·{" "}
            </small>
            {essence.advisory && <small>Uncertain source review · </small>}
            {label && <small>{label} · </small>}
            {essence.paragraphs[0]}
          </p>
        )}
        {live && !essence && a.passageRevision && (
          <InboxPassage id={a.id} revision={a.passageRevision} />
        )}
        <div className="row-bottom">
          {a.author && (
            <>
              <span>{a.author}</span>
              <i />
            </>
          )}
          <span className="read-state">
            {!s.opened && <b />}
            {status(s)}
          </span>
          {s.archived && <Archive size={13} aria-label="Archived" />}
          {showLength && (
            <span>
              {a.wordCount === undefined
                ? a.availableWords
                  ? "Length unknown · " +
                    a.availableWords.toLocaleString() +
                    " available words"
                  : "Length unknown"
                : (a.fullSource === "publisher-feed"
                    ? "Publisher full text · "
                    : a.fullSource === "publisher-page"
                      ? "Extracted full text · "
                      : "Verified · ") +
                  a.wordCount.toLocaleString() +
                  (a.wordCount === 1 ? " word" : " words")}
            </span>
          )}
          {s.saved && <Bookmark aria-label="Saved" size={13} />}
        </div>
      </a>
      <a
        className="quick-original"
        aria-label={"Read original of " + a.title}
        title="Read original"
        href={readerUrl(collection, a.id, "original", live)}
      >
        <BookOpen />
      </a>
    </div>
  );
});
