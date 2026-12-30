// Only these reason codes cross the cache boundary. No prompt, source text,
// editorial notes or free-form model response is suitable for an advisory.
export const reviewAspects = [
  "dates",
  "figures",
  "names",
  "attribution",
  "qualifications",
] as const;
type Aspect = (typeof reviewAspects)[number] | "citation" | "claim" | "context";
export type ReviewIssue =
  | `${Aspect}-${"unsupported" | "uncertain"}`
  | "number-missing"
  | "speaker-missing"
  | "sampled"
  | "simpler-draft"
  | "no-prose"
  | "unfinished"
  | "missing-finding"
  | "opening-only"
  | "missing-explanation"
  | "missing-depth"
  | "review-timeout"
  | "review-unavailable"
  | "invalid-review"
  | "source-limit";

const subjects: Record<Aspect, string> = {
  citation: "A cited passage",
  claim: "Part of the claim",
  context: "The overall interpretation",
  dates: "A date or timeframe",
  figures: "A figure or unit",
  names: "A person, organisation or place",
  attribution: "The speaker or attribution",
  qualifications: "A condition or qualification",
};
const notes: Partial<Record<ReviewIssue, string>> = {
  "number-missing": "A number is missing from the cited passages.",
  "speaker-missing":
    "The cited passages and byline do not identify the speaker.",
  sampled: "Only selected passages were available to Qwen.",
  "simpler-draft": "Qwen needed a simplified second draft.",
  "no-prose": "There was too little source text.",
  unfinished: "The available text ends mid-thought.",
  "missing-finding": "The finding was missing from the available text.",
  "opening-only": "Only the introduction was available.",
  "missing-explanation": "The source lacks an explanation.",
  "missing-depth": "The source lacks supporting detail.",
  "review-timeout": "The local review timed out.",
  "review-unavailable": "The local reviewer could not finish.",
  "invalid-review": "The review was incomplete or malformed.",
  "source-limit": "The review exceeded the local context limit.",
};
export function reviewExplanation(issues?: ReviewIssue[]) {
  if (!Array.isArray(issues)) return "";
  return issues
    .flatMap((issue) => {
      if (typeof issue !== "string") return [];
      if (Object.hasOwn(notes, issue)) return [notes[issue]];
      const [aspect, result] = issue.split("-");
      if (!Object.hasOwn(subjects, aspect)) return [];
      return [
        subjects[aspect as Aspect] +
          (result === "uncertain"
            ? " was uncertain."
            : " lacked direct support."),
      ];
    })
    .join(" ");
}
