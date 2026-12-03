import { memo } from "react";
import { Archive, Bookmark, BookOpen } from "lucide-react";
import { dateLabel, status, type Collection } from "../data/model";
import type { Row } from "../data/search";
import { readerUrl } from "../navigation";

export const InboxRow = memo(function InboxRow({
  row,
  essence,
  selected,
  live,
  collection,
  showLength,
}: {
  row: Row;
  essence?: { coverage: string; paragraphs: readonly string[] };
  selected: boolean;
  live: boolean;
  collection: Collection;
  showLength: boolean;
}) {
  const { a, s } = row;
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
            <small>Essence · </small>
            {essence.coverage !== "complete" && (
              <small>
                {essence.coverage === "excerpt" ? "Excerpt" : "Partial source"}{" "}
                ·{" "}
              </small>
            )}
            {essence.paragraphs[0]}
          </p>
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
