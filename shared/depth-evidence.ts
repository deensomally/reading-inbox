import { unfinishedPassage } from "./edition.ts";
import type { Coverage, Depth } from "./summary.ts";

const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
const navigational =
  /^(?:see (?:also|more|the full)|read (?:also|on|more|the full)|continue reading|subscribe|click here|related (?:articles|topics)|learn more)\b/iu;
const preview =
  /^(?:in (?:this|the next) (?:article|post|episode)[,:]? (?:we|I)(?:’ll|'ll| will)|(?:read|watch|join us|find out) (?:on|how|why|what)|(?:researchers|scientists|we) (?:are investigating|will (?:investigate|examine|test)) (?:how|why|whether))\b/iu;
const setup =
  /\b(?:to (?:evaluate|test|investigate|assess|examine)|(?:our|the) (?:study|team|researchers) (?:used|collected|tested)|(?:we|they) (?:sampled|recruited)|(?:data|samples?) (?:were|was) collected)\b/iu;
const finding =
  /\b(?:found|reveals?|show(?:ed|s)|suggest(?:ed|s)|conclud(?:e|es|ed)|observed (?:that|an?|no)|results? (?:indicat|suggest)|were (?:higher|lower)|increas(?:ed|ing)|decreas(?:ed|ing)|did not differ)\b/iu;
const outside =
  /\b(?:see|refer to|shown in|reported in|set out in|appear in|in the (?:missing|accompanying|following))\s+(?:the )?(?:(?:missing|accompanying|following|omitted)\s+)?(?:table|fig(?:ure)?\.?|chart|appendix|supplement)\b/iu;
const preamble =
  /\b(?:before (?:I|we) (?:begin|proceed)|(?:I|we) (?:shall|will) (?:proceed|turn to|address)|(?:in|during) (?:my|this) (?:talk|address) (?:I|we) will)\b/iu;
const explanatory =
  /\b(?:because|whereas|therefore|compared|since|when|for example|for instance|rather than|measured|recorded|tested|observed|requires?|depends?|evidence|meaning|if|but|however|may|might|result(?:s|ing)? in|as a result|reveals?)\b|\p{N}/iu;
const restatement =
  /^(?:equivalently|in other words|that is(?: to say)?|i\.e\.)[,\s]/iu;
export const evidenceReasons = {
  "no-prose": "This edition contains no substantive passage for this depth.",
  unfinished:
    "The available text breaks off before the thought or its qualification is complete.",
  "missing-finding":
    "The available text supplies a method or refers to other evidence without giving the finding.",
  "opening-only":
    "The available text introduces the topic without establishing the work’s point.",
  "missing-explanation":
    "The available text states a point but supplies too little explanation for Brief.",
  "missing-depth":
    "The available text supplies too little distinct supporting detail for Understanding.",
};
export type DepthDecision =
  { admit: true } | { admit: false; reason: keyof typeof evidenceReasons };
export const evidenceVersion = "depth-evidence-2";

// A positive decision authorises an attempt. Only a grounded draft and independent
// claim review can establish that an implicit work-level point is actually supported.
type EvidenceSource = {
  paragraphs: readonly string[];
  coverage: Coverage | "missing";
  document?: { limitations: string[] };
};
export function depthEvidence(
  edition: EvidenceSource,
  depth: Depth,
): DepthDecision {
  return assessEvidence(edition)(depth);
}

// Segment the retained text only once when the reader checks all three depths.
export function assessEvidence(
  edition: EvidenceSource,
): (depth: Depth) => DepthDecision {
  const stop = (reason: keyof typeof evidenceReasons) => (): DepthDecision => ({
    admit: false,
    reason,
  });
  const partial = edition.coverage !== "complete";
  const units: string[] = [],
    seen = new Set<string>();
  for (const p of edition.paragraphs) {
    for (const { segment } of segmenter.segment(p)) {
      const s = segment.trim();
      const key = s
        .toLocaleLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim();
      if (!key || seen.has(key) || navigational.test(s)) continue;
      seen.add(key);
      units.push(s);
    }
  }
  if (!units.length || edition.coverage === "missing") return stop("no-prose");
  if (unfinishedPassage(units[units.length - 1])) return stop("unfinished");
  const claims = units.filter(
    (s) => !preview.test(s) && !/[?？][”’"')]*$/u.test(s),
  );
  if (!claims.length) return stop("opening-only");
  if (partial && !claims.some((s) => finding.test(s))) {
    const method = claims.some((s) => setup.test(s));
    const pointsOutside = units.some((s) => outside.test(s));
    if (
      (method &&
        (pointsOutside || /[?？][”’"')]*$/u.test(units[units.length - 1]))) ||
      (pointsOutside &&
        edition.document?.limitations.some((s) =>
          /\b(?:chart|table|figure)\b/i.test(s),
        ))
    )
      return stop("missing-finding");
    if (preamble.test(units[units.length - 1])) return stop("opening-only");
  }
  // A dense sentence can supply both a conclusion and its support. Cross-references
  // and repetitions cannot turn a short glossary definition into an explanation.
  const clauses = claims
    .flatMap((s) => s.split(/;\s+|\s+[—–]\s+/u))
    .map((s) => s.trim())
    .filter((s) => s && !restatement.test(s));
  const distinct = claims.filter((s) => !restatement.test(s));
  return (depth) => {
    if (
      depth === "brief" &&
      distinct.length < 2 &&
      !(clauses.length >= 2 && clauses.some((s) => explanatory.test(s)))
    )
      return { admit: false, reason: "missing-explanation" };
    if (
      depth === "understanding" &&
      (clauses.length < 3 ||
        (partial &&
          claims.length <= 3 &&
          !claims.some((s) => explanatory.test(s))))
    )
      return { admit: false, reason: "missing-depth" };
    return { admit: true };
  };
}
