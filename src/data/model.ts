import { readableEdition } from "../../shared/edition";

export const stages = [
  "essence",
  "brief",
  "understanding",
  "original",
] as const;
export type Stage = (typeof stages)[number];
export type SummaryStage = Exclude<Stage, "original">;
export const stageInfo: Record<Stage, [string, string]> = {
  essence: ["Essence", "The central idea in one sentence"],
  brief: ["Brief", "The argument in one paragraph"],
  understanding: [
    "Understanding",
    "The reasoning and caveats in three paragraphs",
  ],
  original: ["Original", "The author's own words"],
};

export type Block =
  | {
      kind: "paragraph" | "heading" | "quote";
      text: string;
      link?: { text: string; href: string };
      inlineLink?: { text: string; href: string };
    }
  | { kind: "list"; items: string[] }
  | { kind: "figure"; src: string; alt: string; caption: string };
export type Delivery =
  | { kind: "rss"; guid: string; blocks: Block[] }
  | { kind: "newsletter"; messageId: string; text: string };
export interface Fixture {
  id: string;
  title: string;
  publication: string;
  author?: string;
  published?: string;
  received: string;
  delivery: Delivery;
  coverage: "complete" | "excerpt" | "missing";
  reason?: string;
  publisher?: string;
  discussion?: string;
  commentsDisabled?: boolean;
}
export interface Article extends Omit<Fixture, "delivery" | "coverage"> {
  coverage: Fixture["coverage"] | "unverified";
  library?: "subscriptions";
  topics?: string[];
  license?: string;
  reviewedDebian?: boolean;
  document?: import("../../shared/original").OriginalDocument;
  provenance?:
    "verified-feed" | "publisher-feed" | "verified-page" | "publisher-page";
  checkPage?: boolean;
  needsInferenceCheck?: boolean;
  pageUrl?: string;
  pageCheckedAt?: number;
  subscriberOnly?: boolean;
  descriptionOnly?: true;
  source: "rss" | "newsletter";
  sourceKey: string;
  portableId?: string;
  sourceRef?: string;
  withdrawn?: boolean;
  backupEdition?: { coverage: Article["coverage"]; license?: string };
  blocks: Block[];
  bodyHash: string;
  permissions: {
    display: boolean;
    copy: boolean;
    retain: boolean;
    summarise: boolean;
    export?: boolean;
    exportSummary?: boolean;
    externalAI?: boolean;
  };
}
export type ArticleListItem = Pick<
  Article,
  "id" | "title" | "publication" | "author" | "published" | "received"
> & {
  library: "demo" | "subscriptions";
  summarySource?: string;
  summaryRevision?: string;
  editionCoverage?: Exclude<Article["coverage"], "missing">;
  passageRevision?: string;
  descriptionOnly?: true;
  subscriberOnly?: boolean;
  newestFirst: number;
  topics: string[];
  wordCount?: number;
  availableWords?: number;
  fullSource?: Article["provenance"];
};

function articleDate({
  published,
  received,
}: Pick<Article, "published" | "received">) {
  const publicationTime = Date.parse(published ?? "");
  return Number.isFinite(publicationTime)
    ? { timestamp: publicationTime, prefix: "" }
    : { timestamp: Date.parse(received), prefix: "Received " };
}

export function articleListItem({
  id,
  title,
  publication,
  author,
  published,
  received,
  library,
  bodyHash,
  sourceKey,
  permissions,
  withdrawn,
  topics,
  coverage,
  reason,
  subscriberOnly,
  descriptionOnly,
}: Article): ArticleListItem {
  // An ascending index keeps equal dates in the v1 order (article ID ascending).
  const { timestamp } = articleDate({ published, received });
  return {
    id,
    title,
    publication,
    author,
    published,
    received,
    library: library ?? "demo",
    ...(library &&
    coverage !== "missing" &&
    readableEdition({ coverage, subscriberOnly, withdrawn, permissions })
      ? {
          editionCoverage: coverage,
          passageRevision: bodyHash,
          subscriberOnly,
        }
      : {}),
    // A newsletter preview has no original passages or on-demand rights.
    ...(library &&
    ((coverage === "missing" &&
      reason === "The feed supplied no readable body.") ||
      reason === "The publisher requested no storage.") &&
    !withdrawn &&
    !subscriberOnly &&
    !permissions.display &&
    !permissions.retain
      ? {
          descriptionOnly: true as const,
          summarySource: sourceKey,
          summaryRevision: bodyHash,
          editionCoverage:
            coverage === "missing" ? ("excerpt" as const) : coverage,
        }
      : {}),
    ...(library &&
    descriptionOnly &&
    !withdrawn &&
    !subscriberOnly &&
    coverage === "excerpt" &&
    !permissions.retain &&
    !permissions.display
      ? {
          descriptionOnly: true as const,
          summarySource: sourceKey,
          summaryRevision: bodyHash,
          editionCoverage: coverage,
        }
      : {}),
    ...(library &&
    !withdrawn &&
    permissions.summarise &&
    permissions.display &&
    permissions.retain
      ? { summarySource: sourceKey, summaryRevision: bodyHash }
      : {}),
    topics: [...new Set(topics?.map((topic) => topic.trim()).filter(Boolean))],
    // IndexedDB omits NaN index keys. Keep even an undated legacy row visible.
    newestFirst: Number.isFinite(timestamp)
      ? -timestamp
      : Number.MAX_SAFE_INTEGER,
  };
}
export interface ReadingState {
  id: string;
  saved: boolean;
  archived: boolean;
  opened: boolean;
  deepest?: Stage;
  lastStage?: Stage;
  publisherOpened?: boolean;
  modified?: Partial<Record<"archived" | "saved" | "progress", number>>;
  archiveOperation?: string;
}
export const initialState = (id: string): ReadingState => ({
  id,
  saved: false,
  archived: false,
  opened: false,
});
export function bodyText(blocks: Block[]) {
  return blocks
    .map((b) =>
      b.kind === "figure"
        ? b.caption
        : b.kind === "list"
          ? b.items.map((t) => "• " + t).join("\n")
          : b.text + (b.link ? " " + b.link.text : ""),
    )
    .join("\n\n");
}
export function status(state: ReadingState) {
  if (state.deepest === "original") return "Original opened";
  if (state.deepest) return "Skimmed";
  return state.opened ? "Opened" : "Unread";
}
export const collections = ["Inbox", "Unread", "Saved", "Archive"] as const;
export type Collection = (typeof collections)[number];
export function belongs(collection: Collection, s: ReadingState) {
  if (collection === "Saved") return s.saved;
  if (collection === "Archive") return s.archived;
  return !s.archived && (collection === "Inbox" || !s.opened);
}
const dateFormat = (long: boolean) =>
  new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: long ? "long" : "short",
    ...(long && { year: "numeric" }),
    timeZone: "UTC",
  });
const shortDate = dateFormat(false),
  longDate = dateFormat(true);
export function dateLabel(
  article: Pick<Article, "published" | "received">,
  long = false,
) {
  const { timestamp, prefix } = articleDate(article);
  if (!Number.isFinite(timestamp)) return "Date unavailable";
  const date = (long ? longDate : shortDate).format(timestamp);
  return prefix + date;
}
