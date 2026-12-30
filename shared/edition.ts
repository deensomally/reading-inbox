import {
  betaEngine,
  qwenEssenceEngine,
  qwenMailEngine,
  qwenFeedEngine,
  qwenPastedEngine,
  extractPrefix,
  type Coverage,
  type Depth,
  type StageSummary,
} from "./summary.ts";

export interface EditionScope {
  coverage: Coverage | "missing";
  subscriberOnly?: boolean;
  withdrawn?: boolean;
  provenance?: string;
  permissions: { display: boolean; retain: boolean };
}

export function readableEdition(a: EditionScope): boolean {
  return (
    !a.withdrawn &&
    a.permissions.display &&
    a.permissions.retain &&
    (a.coverage === "excerpt" ||
      (!a.subscriberOnly &&
        (a.coverage === "complete" || a.coverage === "unverified")))
  );
}

export function editionLabel(a: EditionScope): string {
  if (!readableEdition(a))
    return a.subscriberOnly ? "Subscriber-only article" : "Publisher only";
  return readableLabel(a);
}
export function readableLabel(
  a: Pick<EditionScope, "coverage" | "provenance" | "subscriberOnly">,
  compact = false,
): string {
  if (a.subscriberOnly)
    return compact
      ? "Subscriber-only · Public excerpt"
      : "Subscriber-only · public preview";
  if (a.coverage === "excerpt")
    return compact ? "Excerpt" : "Publisher excerpt";
  if (a.coverage === "unverified") return "Completeness unverified";
  if (a.coverage !== "complete") return "Publisher only";
  if (a.provenance === "publisher-feed") return "Publisher-supplied full text";
  if (a.provenance === "publisher-page") return "Extracted full text";
  return "Verified complete original";
}

// The publisher may discuss an excerpt as a subject. Reject narration about the
// supplied edition itself. Never remove or rewrite a qualification in model prose.
const editionClaims = [
  /\b(?:(?:this|our)\s+|the\s+(?:supplied|available|provided|retained|present|given|above|following)\s+)(?:excerpt|extract|snippet|partial (?:source|text|article)|preview)\b/iu,
  /\b(?:in|from|based on|according to)\s+the\s+(?:excerpt|extract|snippet|preview|full text)\b/iu,
  /(?:^|[.!?;]\s+)the\s+(?:excerpt|extract|snippet|preview)\s+(?!(?:used|read|assigned|chosen|selected|distributed|quoted)\s+(?:in|by|to|during)\b|\bwas\b)/iu,
  /\bthe\s+(?:excerpt|extract|snippet|preview)\s+(?:\p{L}+ly\s+)*(?:argues?|describes?|shows?|reports?|says?|covers?|explains?|presents?|frames?|suggests?|depicts?|opens?|ends?|follows?|portrays?|quotes?|focuses?|recounts?|emphasizes?|is about)\b/iu,
  /\b(?:this|the|our)\s+(?:(?:supplied|available|provided|retained)\s+)?(?:full(?:[- ]length)?|whole|complete|entire|unabridged)\s+(?:article|source|text|paper|edition|work|original)\b/iu,
  /\b(?:the|this)\s+(?:supplied|available|retained|provided)\s+(?:passages?|text|source|edition)\b/iu,
  /\b(?:this|the)\s+(?:text|article|edition|source)\s+(?:is|isn't|isn’t|appears to be|contains|represents)\s+(?:(?:not|only|just|an?|the)\s+)*(?:excerpt(?:ed)?|complete|partial|abridged|unabridged|full[- ]text|incomplete|preview)\b/iu,
  /\bonly (?:part|a portion) of (?:this|the) (?:text|article|source|work) is (?:supplied|available|provided|retained)\b/iu,
];

export function describesEdition(text: string): boolean {
  // A leading scope says where the claim applies, not how much was collected.
  // Check the rest, including any explicit coverage claim. Never edit the prose.
  const rest = text.replace(
    /^In the available text(?:,\s+|['’]s\s+)(?=\S)/iu,
    "",
  );
  return editionClaims.some((rule) => rule.test(rest));
}

export function displayableSummary(
  s: StageSummary | undefined,
  revision: string,
  coverage: EditionScope["coverage"],
  depth: Depth,
  passageCount?: number,
): s is StageSummary {
  return (
    !!s &&
    !s.recovered &&
    s.engine !== qwenFeedEngine &&
    !s.newsletter &&
    s.engine !== qwenMailEngine &&
    !s.pasted &&
    s.engine !== qwenPastedEngine &&
    s.revision === revision &&
    s.coverage === coverage &&
    s.depth === depth &&
    Array.isArray(s.paragraphs) &&
    (depth === "understanding" && s.engine === betaEngine
      ? s.paragraphs.length >= 1 && s.paragraphs.length <= 3
      : s.paragraphs.length === (depth === "understanding" ? 3 : 1)) &&
    !(
      depth === "essence" &&
      s.engine === qwenEssenceEngine &&
      typeof s.paragraphs[0] === "string" &&
      s.paragraphs[0].startsWith(extractPrefix)
    ) &&
    Array.isArray(s.evidence) &&
    s.evidence.length === s.paragraphs.length &&
    s.evidence.every(
      (ids) =>
        Array.isArray(ids) &&
        ids.length > 0 &&
        ids.every(
          (id) =>
            Number.isSafeInteger(id) &&
            id >= 1 &&
            (passageCount === undefined || id <= passageCount),
        ),
    ) &&
    s.paragraphs.every(
      (p) => typeof p === "string" && !!p.trim() && !describesEdition(p),
    )
  );
}

// A feed line is never a reading with reusable passage links. It is
// displayable only on its own current, explicitly marked inbox entry.
export function displayableInbox(
  s: StageSummary | undefined,
  revision: string,
  coverage: EditionScope["coverage"],
  descriptionOnly = false,
): s is StageSummary {
  if (
    s?.recovered ||
    s?.engine === qwenFeedEngine ||
    s?.pasted ||
    s?.newsletter ||
    s?.engine === qwenPastedEngine ||
    s?.engine === qwenMailEngine
  )
    return (
      !!s &&
      (s.recovered !== undefined
        ? (s.recovered === "publisher" || s.recovered === "description") &&
          s.engine === qwenFeedEngine &&
          !s.newsletter &&
          !s.pasted &&
          (!s.sampled || !!s.advisory)
        : s.newsletter === true
          ? s.engine === qwenMailEngine &&
            !s.pasted &&
            (!s.sampled || !!s.advisory)
          : s.pasted === true &&
            s.engine === qwenPastedEngine &&
            !s.advisory &&
            !s.sampled) &&
      !s.descriptionOnly &&
      s.depth === "essence" &&
      s.revision === revision &&
      coverage !== "missing" &&
      s.coverage === coverage &&
      Array.isArray(s.evidence) &&
      s.evidence.length === 0 &&
      Array.isArray(s.paragraphs) &&
      s.paragraphs.length === 1 &&
      typeof s.paragraphs[0] === "string" &&
      !!s.paragraphs[0].trim() &&
      !s.paragraphs[0].startsWith(extractPrefix) &&
      !describesEdition(s.paragraphs[0])
    );
  if (!descriptionOnly)
    return (
      !s?.descriptionOnly &&
      displayableSummary(s, revision, coverage, "essence")
    );
  return (
    !!s &&
    s.descriptionOnly === true &&
    s.engine === qwenEssenceEngine &&
    s.depth === "essence" &&
    s.revision === revision &&
    s.coverage === "excerpt" &&
    coverage === "excerpt" &&
    Array.isArray(s.evidence) &&
    s.evidence.length === 0 &&
    Array.isArray(s.paragraphs) &&
    s.paragraphs.length === 1 &&
    typeof s.paragraphs[0] === "string" &&
    !!s.paragraphs[0].trim() &&
    !s.paragraphs[0].startsWith(extractPrefix) &&
    !describesEdition(s.paragraphs[0])
  );
}

const unfinished =
  /(?:\b(?:although|whereas|unless|except|because)|[,;:—]|…|\.{3})\s*$/iu;
const dependentOpening =
  /^(?:however\b|but\b|nevertheless\b|by contrast\b|therefore\b|these findings\b|for this reason\b|[.…]{2,}|…|[“‘"]|(?:dear|ladies and gentlemen|gentlemen)[, ])/iu;
const qualifyingNext =
  /^(?:however\b|but\b|although\b|except\b|nevertheless\b|yet\b|this (?:does not|doesn't)|by contrast\b|on the other hand\b|that (?:only|does not))/iu;
export const unfinishedPassage = (s: string) => unfinished.test(s.trim());
export function passageRange(
  paragraphs: readonly string[],
): [number, number] | undefined {
  const body = (s: string) =>
    /[\p{L}\p{N}]/u.test(s) &&
    (/[.!?。！？][”’"')\]]*$/u.test(s.trim()) ||
      s.trim().split(/\s+/u).length >= 8);
  const first = paragraphs.findIndex(body);
  if (
    first < 0 ||
    dependentOpening.test(paragraphs[first].trim()) ||
    unfinishedPassage(paragraphs[first])
  )
    return;
  let end = first;
  const next = paragraphs[first + 1];
  if (next && body(next) && paragraphs[first].length + 2 + next.length <= 2600)
    end++;
  while (
    end + 1 < paragraphs.length &&
    qualifyingNext.test(paragraphs[end + 1].trim())
  )
    end++;
  if (
    end - first > 2 ||
    paragraphs.slice(first, end + 1).join("\n\n").length > 2600 ||
    unfinishedPassage(paragraphs[end])
  )
    return;
  return [first + 1, end + 1];
}
