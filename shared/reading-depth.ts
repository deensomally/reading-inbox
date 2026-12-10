import type { Depth } from "./summary.ts";

const sentences = new Intl.Segmenter("en", { granularity: "sentence" });
const navigation =
  /^(?:more information (?:about|on)|many thanks|thanks (?:to|for)|congratulations|(?:click|subscribe|stay tuned|continue reading)\b|(?:read|see|visit) (?:more|also|part \d|the full)|what[’']?s next\b)/iu;
const restatement =
  /^(?:in other words|put (?:another way|simply)|that is to say|to reiterate)[,:]?\s*/iu;
const attribution =
  /^(?:[Bb]y\s+\p{Lu}|[“"]?\p{Lu}[\p{L}’'-]+(?: \p{Lu}[\p{L}’'-]+){0,3}:\s)/u;
const support =
  /\b(?:measur(?:ed|ements?)|recorded|observed|found|experiments?|survey(?:ed)?|evidence|for (?:example|instance)|compared (?:with|to)|in contrast)\b/iu;
const explanation =
  /\b(?:because|therefore|explains?|depends? on|as a result|due to|leads? to|whereas|so that|rather than)\b/iu;
const qualification =
  /\b(?:however|although|unless|uncertain(?:ty)?|cannot (?:establish|exclude)|may|might|only if|not yet|on the other hand|limited by)\b/iu;

// Estimate whether another depth could contribute distinct material. Reading and
// processing permissions and the evidence needed to support an answer are separate.
export function usefulDepth(paragraphs: readonly string[]): Depth {
  const seen = new Set<string>();
  const vocabulary = new Set<string>();
  let points = 0,
    developed = 0,
    voices = 0,
    developedVoices = 0;
  let evidence = false,
    reason = false,
    caveat = false;
  for (const paragraph of paragraphs) {
    let details = 0,
      linked = false;
    const voice = attribution.test(paragraph.trim());
    for (const { segment } of sentences.segment(
      paragraph.replace(/\s+/gu, " ").trim(),
    )) {
      for (const part of segment.split(/;\s*|\s+[—–]\s+/u)) {
        const text = part.trim();
        if (!text || navigation.test(text) || /[?？][”’"')]*$/u.test(text))
          continue;
        const terms =
          text
            .toLowerCase()
            .replace(restatement, "")
            .match(/[\p{L}\p{N}]+/gu) ?? [];
        const key = terms.join(" ").replace(/\p{N}+/gu, "#");
        if (!key || seen.has(key)) continue;
        seen.add(key);
        // Ignore labels and repetitions with superficial changes. A short clause
        // can still matter, especially when it qualifies an earlier observation.
        if (
          terms.length < 3 &&
          !/[\p{Script=Han}\p{Script=Thai}\p{Script=Hiragana}]/u.test(text)
        )
          continue;
        const novel = terms.filter((t) => !vocabulary.has(t));
        for (const term of terms) vocabulary.add(term);
        if (!novel.length || (restatement.test(text) && novel.length < 3))
          continue;
        details++;
        const explains = explanation.test(text),
          qualifies = qualification.test(text);
        evidence ||= support.test(text);
        reason ||= explains;
        caveat ||= qualifies;
        linked ||= explains || qualifies || support.test(text);
      }
    }
    points += details;
    if (details >= 2) developed++;
    if (voice && details) {
      voices++;
      if (details >= 3 && linked) developedVoices++;
    }
  }
  // Several answers to one question support a synthesis. They only justify a
  // further explanation when more than one contributor develops their reasoning.
  if (voices >= 2 && developedVoices < 2) return "brief";
  if (
    (points >= 3 && evidence && reason && caveat) ||
    (points >= 5 && developed >= 2 && (evidence || reason || caveat)) ||
    (points >= 7 && developed >= 3)
  )
    return "understanding";
  if (
    voices >= 2 ||
    points >= 4 ||
    (points >= 2 && (evidence || reason || caveat))
  )
    return "brief";
  return "essence";
}

export const depthExplanation = {
  essence:
    "Essence covers the main point of this edition. Original has the publisher’s wording.",
  brief:
    "Brief brings together the distinct points in this edition. Original has the remaining detail.",
};

// Use a narrow exact-sentence check after grounding. A changed number, negation
// or qualification is enough to leave the decision to the independent reviewer.
export function repeatsSummary(
  draft: readonly string[],
  earlier: readonly string[],
): boolean {
  const units = (paragraphs: readonly string[]) =>
    paragraphs
      .flatMap((p) =>
        Array.from(sentences.segment(p), ({ segment }) =>
          segment
            .normalize("NFC")
            .replace(/\s+/gu, " ")
            .trim()
            .replace(/[.!?。！？]+$/u, ""),
        ),
      )
      .filter(Boolean);
  const existing = new Set(units(earlier));
  const proposed = units(draft);
  return proposed.length > 0 && proposed.every((s) => existing.has(s));
}
