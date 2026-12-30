import { qwenEssenceEngine } from "../../shared/summary";
import { memo } from "react";
import { Archive, Bookmark, BookOpen } from "lucide-react";
import { dateLabel, status, type Collection } from "../data/model";
import type { Row } from "../data/search";
import { readerUrl } from "../navigation";

export const InboxRow = memo(function InboxRow({
  row,
  essence,
  selected,
  collection,
  showLength,
}: {
  row: Row;
  essence?: {
    coverage: string;
    paragraphs: readonly string[];
    engine?: string;
    advisory?: boolean;
    descriptionOnly?: true;
    newsletter?: true;
    recovered?: "publisher" | "description";
    pasted?: true;
  };
  selected: boolean;
  collection: Collection;
  showLength: boolean;
}) {
  const { a, s } = row;
  const label = essence?.recovered
    ? essence.recovered === "publisher"
      ? "From publisher feed"
      : "From feed description"
    : essence?.newsletter
      ? "From email"
      : essence?.pasted
        ? "From pasted text"
        : essence?.descriptionOnly
          ? "From feed description"
          : essence?.coverage === "excerpt"
            ? "Excerpt"
            : undefined;
  return (
    <div className={"article-row" + (selected ? " selected" : "")}>
      <a
        className="row-link"
        id={"row-" + a.id}
        href={readerUrl(collection, a.id, "brief")}
      >
        <div className="row-top">
          <span>{a.publication}</span>
          <time dateTime={a.published ?? a.received}>{dateLabel(a)}</time>
        </div>
        <h2>{a.title}</h2>
        {essence && (
          <p className="inbox-essence">
            <small>Essence · </small>
            {essence.advisory && (
              <small>
                {essence.recovered ||
                essence.newsletter ||
                essence.engine === qwenEssenceEngine
                  ? "Unverified"
                  : "Uncertain source review"}{" "}
                ·{" "}
              </small>
            )}
            {label && <small>{label} · </small>}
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
          {showLength && <WordCount a={a} />}
          {s.saved && <Bookmark aria-label="Saved" size={13} />}
        </div>
      </a>
      <a
        className="quick-original"
        aria-label={"Read original of " + a.title}
        title="Read original"
        href={readerUrl(collection, a.id, "original")}
      >
        <BookOpen />
      </a>
    </div>
  );
});

export function WordCount({ a }: { a: Row["a"] }) {
  return (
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
  );
}
