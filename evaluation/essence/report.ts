import { type Attempt, type Point } from "./comparison.ts";
import { arms, signature, shuffle, type Fixture, type Row } from "./study.ts";

// Separate human judgements from mechanical checks. All criteria must be
// answered, even for a withheld, readable draft. Never infer truth from a vote.
export const criteria = [
  "central",
  "useful",
  "materialError",
  "unsupported",
  "wrongAttribution",
  "lostQualification",
  "badCitation",
] as const;
export type Grade = Record<(typeof criteria)[number], boolean>;
type Blind = {
  caseNumber: number;
  readings: { draft: Point; grade: Record<keyof Grade, boolean | null> }[];
}[];
export function sources(c: Fixture) {
  return {
    author: c.author,
    publication: c.publication,
    title: c.title,
    coverage: c.coverage,
    passages: c.paragraphs.map((text, i) => ({ id: i + 1, text })),
  };
}
export function packet(cases: Fixture[], rows: Row[]) {
  return shuffle(rows).map((r) => {
    const c = cases[r.index];
    const set = new Map<string, Point>();
    for (const attempt of arms.flatMap((arm) => r.arms[arm])) {
      if (attempt.draft) set.set(signature(attempt.draft), attempt.draft);
    }
    return {
      caseNumber: r.index + 1,
      ...sources(c),
      readings: shuffle([...set.values()]).map((draft) => ({
        draft,
        grade: Object.fromEntries(criteria.map((key) => [key, null])) as Record<
          keyof Grade,
          boolean | null
        >,
      })),
    };
  });
}

function graded(rows: Row[], file: Blind) {
  const grades = new Map<string, Grade>();
  const key = (i: number, draft: Point) =>
    JSON.stringify([i, signature(draft)]);
  const expected = new Set(
    rows.flatMap((row) =>
      arms.flatMap((arm) =>
        row.arms[arm].flatMap((t) =>
          t.draft ? [key(row.index, t.draft)] : [],
        ),
      ),
    ),
  );
  const pending = new Set(rows.map((r) => r.index));
  for (const item of file) {
    const i = item.caseNumber - 1;
    if (!Number.isInteger(item.caseNumber) || !pending.delete(i))
      throw Error("Invalid case");
    for (const { draft, grade } of item.readings) {
      const k = key(i, draft);
      if (
        !expected.delete(k) ||
        !criteria.every((c) => typeof grade[c] === "boolean")
      )
        throw Error("Invalid grade");
      grades.set(k, grade as Grade);
    }
  }
  if (expected.size || pending.size) throw Error("Missing assessments");
  return (r: Row, t: Attempt) =>
    t.draft ? grades.get(key(r.index, t.draft)) : undefined;
}

const accurate = (g: Grade) =>
  g.central &&
  !g.materialError &&
  !g.unsupported &&
  !g.wrongAttribution &&
  !g.lostQualification &&
  !g.badCitation;
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const round = (n: number) => Math.round(n * 100) / 100;
const rate = (n: number, d: number) => (d ? round((n * 100) / d) : null);
const time = (t: Attempt) => t.ms.generate + t.ms.shorten + t.ms.review;
const times = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    n: values.length,
    totalMs: round(sum(sorted)),
    meanMs: values.length ? round(sum(sorted) / sorted.length) : null,
    medianMs: values.length
      ? round(
          (sorted[Math.floor((sorted.length - 1) / 2)] +
            sorted[Math.floor(sorted.length / 2)]) /
            2,
        )
      : null,
    p95Ms: values.length
      ? round(sorted[Math.ceil(sorted.length * 0.95) - 1])
      : null,
  };
};
const confusion = () => ({
  sound: 0,
  faulty: 0,
  falseRefusals: 0,
  falseAcceptances: 0,
});
function count(
  v: ReturnType<typeof confusion>,
  sound: boolean,
  accepted: boolean,
) {
  if (sound) {
    v.sound++;
    if (!accepted) v.falseRefusals++;
  } else {
    v.faulty++;
    if (accepted) v.falseAcceptances++;
  }
}

// Only fixed keys and aggregate numbers cross this boundary. Never include
// verdict keys (passage IDs), article metadata, grader notes or provider text.
export function report(rows: Row[], file: Blind) {
  if (!rows.length) throw Error("No complete pairs");
  const grade = graded(rows, file);
  function outcome(
    arm: (typeof arms)[number],
    phase: "first" | "recovery" | "final",
  ) {
    const decisions = confusion();
    let accurateWithoutVerdict = 0;
    const quality = {
      graded: 0,
      central: 0,
      usefulAndAccurate: 0,
      materialError: 0,
      unsupported: 0,
      wrongAttribution: 0,
      lostQualification: 0,
      badCitation: 0,
    };
    const accepted = { ...quality };
    const reasons: Record<string, number> = {};
    const failedDuring = { generate: 0, shorten: 0, review: 0, preflight: 0 };
    const reviewFlags = {
      irrelevantCitation: 0,
      unsupportedClause: 0,
      contextOrFocus: 0,
      uncertain: 0,
    };
    let n = 0,
      success = 0;
    for (const r of rows) {
      const attempt =
        phase === "first"
          ? r.arms[arm][0]
          : phase === "recovery"
            ? r.arms[arm][1]
            : r.arms[arm].at(-1);
      if (!attempt) continue;
      n++;
      const pass = attempt.gate === "accepted";
      const g = grade(r, attempt);
      if (pass) {
        success++;
        if (!g) throw Error("Accepted without a grade");
      }
      // Group validation diagnostics with a closed vocabulary.
      const reason =
        [
          "accepted",
          "claim",
          "speaker",
          "number",
          "duplicate",
          "citation",
          "central_context",
          "uncertain",
          "invalid_review",
          "invalid_json",
          "source_limit",
          "missing_evidence",
          "invalid_passage",
          "unsupported_anchor",
          "prose_limit",
          "blank_prose",
          "multiline",
          "sentence_count",
          "incomplete",
          "edition_narration",
          "answer_shape",
        ].find((x) => x === attempt.gate) ?? "other";
      reasons[reason] = (reasons[reason] ?? 0) + 1;
      if (!pass) {
        if (attempt.failedPhase === "review") failedDuring.review++;
        else if (attempt.failedPhase === "generate") failedDuring.generate++;
        else if (attempt.failedPhase === "shorten") failedDuring.shorten++;
        else failedDuring.preflight++;
      }
      const v = attempt.votes;
      if (v) {
        if (v.s1 === "unsupported") reviewFlags.unsupportedClause++;
        if (v.overall === "unsupported") reviewFlags.contextOrFocus++;
        if (
          Object.entries(v).some(
            ([k, vote]) => k.startsWith("s1_p") && vote === "unsupported",
          )
        )
          reviewFlags.irrelevantCitation++;
        if (Object.values(v).includes("uncertain")) reviewFlags.uncertain++;
      }
      if (!g) continue;
      if (attempt.votes) count(decisions, accurate(g), pass);
      else if (!pass && accurate(g)) accurateWithoutVerdict++;
      for (const metrics of pass ? [quality, accepted] : [quality]) {
        metrics.graded++;
        if (g.central) metrics.central++;
        if (accurate(g) && g.useful) metrics.usefulAndAccurate++;
        for (const k of [
          "materialError",
          "unsupported",
          "wrongAttribution",
          "lostQualification",
          "badCitation",
        ] as const)
          if (g[k]) metrics[k]++;
      }
    }
    return {
      eligible: n,
      passed: success,
      acceptancePct: rate(success, n),
      usefulCoveragePct: rate(accepted.usefulAndAccurate, n),
      // Illustrative one-sided binomial bound. This small stratified set
      // cannot certify a deployment with no observed defects.
      zeroDefectUpper95Pct:
        success && !decisions.falseAcceptances
          ? round(100 * (1 - 0.05 ** (1 / success)))
          : null,
      reasons,
      failedDuring,
      reviewFlags,
      allReadableDrafts: quality,
      accepted,
      decisions,
      accurateWithoutVerdict,
    };
  }
  function stats(arm: (typeof arms)[number]) {
    const attempts = rows.flatMap((r) => r.arms[arm]);
    const elapsed = rows.map((r) => sum(r.arms[arm].map(time)));
    const total = times(elapsed),
      mean = total.meanMs;
    const first = outcome(arm, "first"),
      final = outcome(arm, "final");
    return {
      first,
      final,
      calls: sum(attempts.map((a) => a.calls)),
      generate: times(attempts.map((t) => t.ms.generate).filter(Boolean)),
      shorten: times(attempts.map((t) => t.ms.shorten).filter(Boolean)),
      review: times(attempts.map((t) => t.ms.review).filter(Boolean)),
      firstAttempt: times(rows.map((r) => time(r.arms[arm][0]))),
      recovery: {
        ...outcome(arm, "recovery"),
        time: times(rows.flatMap((r) => r.arms[arm].slice(1).map(time))),
      },
      total,
      projection30min: mean
        ? {
            attempts: Math.floor(1800000 / mean),
            accepted: Math.floor(
              ((1800000 / mean) * final.passed) / rows.length,
            ),
            initial50Minutes: round((50 * mean) / 60000),
            next25Minutes: round((25 * mean) / 60000),
          }
        : null,
    };
  }
  function verifier(mode: "released" | "shadow") {
    // Compare on the intersection, but never hide a faulty acceptance
    // or charge both assessors for one missing vote.
    const controls = confusion(),
      combined = confusion(),
      natural = confusion();
    const matched = { controls: confusion(), natural: confusion() };
    const controlsMs: number[] = [],
      naturalMs: number[] = [];
    const incomplete = { controls: 0, natural: 0 };
    for (const row of rows) {
      for (const truth of ["sound", "fault"] as const) {
        const pair = row.controls[truth],
          check = pair[mode];
        controlsMs.push(check.ms);
        if (!check.votes) {
          incomplete.controls++;
          continue;
        }
        const accepted = check.gate === "accepted";
        count(controls, truth === "sound", accepted);
        count(
          combined,
          truth === "sound",
          check.mechanical === "passed" && accepted,
        );
        if (pair.released.votes && pair.shadow.votes)
          count(matched.controls, truth === "sound", accepted);
      }
      for (const { draft, check } of row.shadows) {
        const t = arms
          .flatMap((a) => row.arms[a])
          .find(
            (t) =>
              t.reviewed && t.draft && signature(t.draft) === signature(draft),
          )!;
        const result = mode === "released" ? t : check;
        naturalMs.push(mode === "released" ? t.ms.review : check.ms);
        if (!result.votes) {
          incomplete.natural++;
          continue;
        }
        const sound = accurate(grade(row, t)!);
        count(natural, sound, result.gate === "accepted");
        if (t.votes && check.votes)
          count(matched.natural, sound, result.gate === "accepted");
      }
    }
    return {
      controls,
      combined,
      natural,
      matched,
      incomplete,
      controlTime: times(controlsMs),
      draftTime: times(naturalMs),
    };
  }
  const paired = {
    bothUseful: 0,
    releasedOnly: 0,
    candidateOnly: 0,
    neither: 0,
  };
  for (const r of rows) {
    const [a, b] = arms.map((arm) => {
      const t = r.arms[arm].at(-1)!;
      const g = grade(r, t);
      return t.gate === "accepted" && g && accurate(g) && g.useful;
    });
    paired[
      a ? (b ? "bothUseful" : "releasedOnly") : b ? "candidateOnly" : "neither"
    ]++;
  }
  const discordant = paired.releasedOnly + paired.candidateOnly;
  let terms = 1,
    tail = 1;
  for (
    let k = 1;
    k <= Math.min(paired.releasedOnly, paired.candidateOnly);
    k++
  ) {
    terms = (terms * (discordant - k + 1)) / k;
    tail += terms;
  }
  const extra = rows.flatMap((r) => [
    ...Object.values(r.controls).flatMap((c) => [c.released.ms, c.shadow.ms]),
    ...r.shadows.map((s) => s.check.ms),
  ]);
  const released = stats("released"),
    candidate = stats("candidate");
  return {
    pairs: rows.length,
    released,
    candidate,
    paired,
    pairedExactTwoSidedP: Math.min(1, (2 * tail) / 2 ** discordant),
    verifiers: { released: verifier("released"), shadow: verifier("shadow") },
    diagnosticOverhead: times(extra),
    measuredComputeMs: round(
      released.total.totalMs + candidate.total.totalMs + sum(extra),
    ),
  };
}
