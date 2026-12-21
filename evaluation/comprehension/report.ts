import {
  accurate,
  axes,
  key,
  useful,
  type Grade,
  type History,
  type Marks,
} from "./grading.ts";
import { requireCheck, type Draft, type Fixture } from "./study.ts";
import { screenControls, type Run, type Result } from "./runner.ts";
import type { Stat } from "./device.ts";

export function interval(x: number, n: number) {
  if (!n) return null;
  const z = 1.96,
    p = x / n,
    d = 1 + (z * z) / n,
    c = (p + (z * z) / (2 * n)) / d,
    w = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - w), Math.min(1, c + w)];
}
const tally = (labels: string[]) =>
  labels.reduce<Record<string, number>>((r, label) => {
    r[label] = (r[label] ?? 0) + 1;
    return r;
  }, {});
const count = <T>(values: T[], test: (v: T) => boolean) =>
  values.filter(test).length;
type Reading = { grade?: Grade; pass: boolean };
function score(readings: Reading[]) {
  const n = readings.length;
  const accepted: Grade[] = [],
    withheld: Grade[] = [];
  for (const { pass, grade } of readings) {
    if (pass) requireCheck(grade);
    if (grade) (pass ? accepted : withheld).push(grade);
  }
  const sound = count(accepted, accurate),
    hits = count(accepted, useful),
    lost = count(withheld, accurate);
  const defects = count(accepted, (g) => axes.slice(2).some((f) => g[f]));
  return {
    eligible: n,
    graded: accepted.length + withheld.length,
    accepted: accepted.length,
    usefulAndAccurate: hits,
    coverage: n ? hits / n : null,
    wilson95: interval(hits, n),
    falseAccepted: accepted.length - sound,
    acceptedWithDefect: defects,
    centralOnlyFailures: accepted.length - sound - defects,
    soundWithheld: lost,
    soundAvailable: lost + sound,
    citationSupported: accepted.length - count(accepted, (g) => g.badCitation),
    acceptedFlags: Object.fromEntries(
      axes.map((f) => [f, count(accepted, (g) => g[f])]),
    ),
  };
}
const at = (marks: Marks, index: number, draft?: Draft) => {
  if (!draft) return;
  const g = marks[key({ index, draft })];
  requireCheck(g, "missing-grade");
  return g;
};
export function legacyReview(history: History, marks: Marks) {
  return {
    controls: history.controls,
    uniqueDrafts: history.voters.length,
    generated: Object.fromEntries(
      (["released", "shadow"] as const).map((mode) => {
        const valid = history.voters.flatMap((v) =>
          v[mode].votes
            ? [{ pass: v[mode].gate === "accepted", grade: marks[v.token] }]
            : [],
        );
        return [
          mode,
          {
            missing: history.voters.length - valid.length,
            validVotes: score(valid),
          },
        ];
      }),
    ),
  };
}
export function historical(history: History, marks: Marks) {
  return Object.fromEntries(
    Object.entries(history.arms).map(([arm, rows]) => {
      const stage = (last: boolean) =>
        rows.map(({ index, attempts }) => {
          const t = last ? attempts.at(-1)! : attempts[0];
          return {
            grade: at(marks, index, t.draft ? [t.draft] : undefined),
            pass: t.gate === "accepted",
            reviewed: !!t.votes,
          };
        });
      const first = stage(false),
        last = stage(true);
      const status = (g?: Grade) =>
        !g ? "absent" : accurate(g) ? "sound" : "faulty";
      return [
        arm,
        {
          first: score(first),
          final: score(last),
          recoveryTransitions: tally(
            rows.flatMap(({ attempts }, i) =>
              attempts.length > 1
                ? [status(first[i].grade) + "-to-" + status(last[i].grade)]
                : [],
            ),
          ),
          reviewedFinal: score(last.filter((t) => t.reviewed)),
        },
      ];
    }),
  );
}

function times(ms: number[]) {
  if (!ms.length) return { n: 0 };
  const sorted = ms.slice().sort((a, b) => a - b),
    n = sorted.length;
  return {
    n,
    totalMs: sorted.reduce((a, b) => a + b, 0),
    medianMs: (sorted[Math.floor(n / 2)] + sorted[Math.floor((n - 1) / 2)]) / 2,
    p95Ms: sorted[Math.ceil(0.95 * n) - 1],
  };
}
const stats = (r?: Result) => (r?.stat ? [r.stat] : []);
function performanceFor(log: Stat[]) {
  const timing = (cold: boolean) =>
    times(log.filter((x) => x.cold === cold).map((x) => x.elapsedMs));
  if (!log.length) return { n: 0 };
  return {
    all: times(log.map((x) => x.elapsedMs)),
    cold: timing(true),
    warm: timing(false),
    load: times(log.map((x) => x.loadMs)),
    inputTokens: log.reduce((n, x) => n + x.input, 0),
    outputTokensIncludingThinking: log.reduce((n, x) => n + x.output, 0),
    thinkingResponses: count(log, (x) => x.thinking),
    peakC: Math.max(...log.map((x) => x.peak.maxC)),
    peakRAMMiB: Math.max(...log.map((x) => x.peak.maxUsedMiB)),
    minimumFreeMiB: Math.min(...log.map((x) => x.peak.minFreeMiB)),
    peakVRAMMiB: Math.max(...log.map((x) => x.peak.maxUsedVRAMMiB)),
    maxGPU: Math.max(...log.map((x) => x.peak.maxGPU)),
    maxCPU: Math.max(...log.map((x) => x.peak.maxCPU)),
    maxResidentBytes: Math.max(...log.map((x) => x.resident)),
    maxOffloadedToHostBytes: Math.max(...log.map((x) => x.resident - x.vram)),
  };
}

export function summary(run: Run, marks: Marks, cases: Fixture[]) {
  const rows = run.rows,
    checks = screenControls(cases);
  const samples = rows.map(({ index, generated: g, decision, passage }) => {
    const grade = at(marks, index, g.draft),
      literal = at(marks, index, passage);
    const pass = g.gate === "passed" && decision?.gate === "accept";
    return {
      pass,
      grade,
      literal,
      mechanical: g.gate === "passed",
      valid: decision?.gate === "accept" || decision?.gate === "reject",
    };
  });
  const primary = score(samples);
  const raw = score(samples.map((s) => ({ ...s, pass: s.mechanical })));
  const eligible = score(samples.map((s) => ({ ...s, pass: !!s.grade })));
  const reviewed = score(samples.filter((s) => s.valid));
  const rejected = samples.filter((s) => s.valid && !s.pass);
  const lostVotes = samples.filter((s) => s.mechanical && !s.valid);
  const soundLost = count(rejected, (s) => !!s.grade && accurate(s.grade));
  const paired = rows.flatMap(({ generated: g, decision: v }) =>
    g.stat && v?.stat ? [g.stat.elapsedMs + v.stat.elapsedMs] : [],
  );
  const controls = (type: "sound" | "fault") => {
    const decisions = rows.map((r) => r.controls[type].gate);
    const permitted = decisions.map((v, i) =>
      checks[i][type] === "passed" ? v : "blocked",
    );
    return {
      verifier: tally(decisions),
      combined: tally(permitted),
      invalid: count(decisions, (v) => !["accept", "reject"].includes(v)),
    };
  };
  const sound = controls("sound"),
    fault = controls("fault");
  const invalid = rows.some(
    (r) =>
      (r.decision && !["accept", "reject"].includes(r.decision.gate)) ||
      ["interrupted", "incomplete", "context"].includes(r.generated.gate),
  );
  const passages = score(
    samples.map((s) => ({ pass: !!s.literal, grade: s.literal })),
  );
  const fallback = score(
    samples.map((s) => ({
      pass: !s.pass && !!s.literal,
      grade: s.pass ? undefined : s.literal,
    })),
  );
  return {
    name: run.name,
    primary,
    readableBeforeChecks: eligible,
    mechanicalOnly: raw,
    generatedGates: tally(rows.map((r) => r.generated.gate)),
    reviews: tally(rows.map((r) => r.decision?.gate ?? "not-asked")),
    validVotesOnly: reviewed,
    verifierEffect: {
      faultsStopped: rejected.length - soundLost,
      falseRefused: soundLost,
      usefulLost: count(rejected, (s) => !!s.grade && useful(s.grade)),
      missingValidVote: lostVotes.length,
      soundWithoutVote: count(lostVotes, (s) => !!s.grade && accurate(s.grade)),
    },
    controls: { sound, fault },
    literalPassages: passages,
    hybrid: {
      generated: primary.usefulAndAccurate,
      verbatimOnly: fallback,
      unfilled: rows.length - primary.accepted - fallback.accepted,
    },
    measured: {
      generation: performanceFor(rows.flatMap((r) => stats(r.generated))),
      review: performanceFor(rows.flatMap((r) => stats(r.decision))),
      controlCalls: performanceFor(
        rows.flatMap((r) => [
          ...stats(r.controls.fault),
          ...stats(r.controls.sound),
        ]),
      ),
      pairedModelMs: times(paired),
    },
    reachedAspiration: (primary.coverage ?? 0) >= 0.8,
    eligibleForHoldout:
      primary.usefulAndAccurate > 0 &&
      !primary.falseAccepted &&
      !fault.verifier.accept &&
      !sound.invalid &&
      !fault.invalid &&
      !invalid,
  };
}

export function differences(runs: Run[], marks: Marks) {
  const samples = runs.map(
    (r) =>
      new Map(
        r.rows.map(({ index, generated, decision }) => {
          const g = at(marks, index, generated.draft);
          return [
            index,
            !!g &&
              generated.gate === "passed" &&
              decision?.gate === "accept" &&
              useful(g),
          ];
        }),
      ),
  );
  return runs.flatMap((left, i) =>
    runs.slice(i + 1).map((right, j) => {
      const compared = samples[i + j + 1];
      const outcomes = tally(
        [...samples[i]].map(([index, x]) => {
          requireCheck(compared.has(index));
          const y = compared.get(index);
          return x ? (y ? "both" : "leftOnly") : y ? "rightOnly" : "neither";
        }),
      );
      return { left: left.name, right: right.name, outcomes };
    }),
  );
}
