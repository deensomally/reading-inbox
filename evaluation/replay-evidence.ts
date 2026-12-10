// Read-only replay on retired evidence records. This command has no provider transport.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { depthEvidence } from "../service/depth-evidence.ts";
import {
  prepareClaimReview,
  confirmsClaims,
  type Draft,
  type ReviewEdition,
} from "../service/claim-review.ts";
import { InvalidSummary } from "../service/grounded-summary.ts";
import { summaryDepths, type Depth } from "../shared/summary.ts";

const root = process.argv[2];
if (!root)
  throw Error("Pass the local independent-evidence records directory.");
globalThis.fetch = () => {
  throw Error("Offline replay cannot make network requests.");
};
const read = <T>(p: string): T =>
  JSON.parse(readFileSync(join(resolve(root), p), "utf8"));
const hash = (b: Buffer | string) =>
  createHash("sha256").update(b).digest("hex");
const seal = read<{ sha256: string; files: Record<string, string> }>(
  "seal.json",
);
assert.equal(
  seal.sha256,
  "1743b59d60f08cd40e964a7db0e04038d0bf67bc4e3b9c22aaabc1b4953f453d",
);
assert.equal(hash(JSON.stringify(seal.files)), seal.sha256);
for (const [n, h] of Object.entries(seal.files))
  assert.equal(hash(readFileSync(join(root, n))), h, n);
interface Verdict {
  workAtDepth: string;
  faithful: string;
  units: { id: string; status: string; passages: number[] }[];
}
interface Attempt {
  answer: Draft | null;
}
interface OldReview {
  outcome: string;
  receipt: unknown;
  verdict: Verdict | null;
}
interface Natural {
  articleId: string;
  depth: Depth;
  model: string;
  selectedAttempt: "first" | "repair" | null;
  first: Attempt | null;
  repair: Attempt | null;
  verification: OldReview | null;
  gate: { status: string };
}
interface Control {
  id: string;
  verification: OldReview | null;
}
const editions = read<ReviewEdition[]>("locked/articles.json");
const result = read<{
  seal: string;
  natural: Natural[];
  challenges: Control[];
}>("results.json");
assert.equal(result.seal, seal.sha256);
const evidence = (a: ReviewEdition, d: Depth) => depthEvidence(a, d).admit;
const byId = new Map(editions.map((a) => [a.id, a]));
// Compute routing and review decisions before looking up editorial judgments.
const routes = editions.flatMap((a) =>
  summaryDepths.map((depth) => ({
    id: a.id,
    depth,
    coverage: a.coverage,
    previously:
      result.natural.find((n) => n.articleId === a.id && n.depth === depth)
        ?.gate.status === "attempt",
    now: evidence(a, depth),
  })),
);
function replay(a: ReviewEdition, d: Depth, draft: Draft, v: Verdict) {
  try {
    const p = prepareClaimReview(a, d, draft);
    if (!p) return false;
    // Legacy verdicts cover whole sentences. They cannot tell us how the new
    // verifier would split or judge clauses. Never use this adapter to serve a reader.
    const units = v.units.map((u) => ({
      id: u.id,
      claims: [
        {
          text: p.packet.units.find((t) => t.id === u.id)?.text,
          status: u.status,
          passages: u.passages,
        },
      ],
    }));
    return confirmsClaims(p, p.binding, {
      workAtDepth: v.workAtDepth,
      faithful: v.faithful,
      units,
    });
  } catch (err) {
    if (err instanceof InvalidSummary) return false;
    throw err;
  }
}
const natural = result.natural.flatMap((n) => {
  const v = n.verification,
    draft = n.selectedAttempt && n[n.selectedAttempt]?.answer;
  if (!v?.receipt || !v.verdict || !draft) return [];
  const a = byId.get(n.articleId)!;
  return [
    {
      id: n.articleId,
      depth: n.depth,
      model: n.model,
      phase: n.selectedAttempt,
      previously: v.outcome === "confirmed",
      now: evidence(a, n.depth) && replay(a, n.depth, draft, v.verdict),
    },
  ];
});
const controls = read<
  { id: string; articleId: string; depth: Depth; answer: Draft }[]
>("locked/challenges.json");
const observed = result.challenges.flatMap((c) => {
  const v = c.verification;
  if (!v?.receipt || !v.verdict) return [];
  const spec = controls.find((s) => s.id === c.id)!;
  return [
    {
      id: c.id,
      previously: v.outcome === "confirmed",
      now: replay(
        byId.get(spec.articleId)!,
        spec.depth,
        spec.answer,
        v.verdict,
      ),
    },
  ];
});
const gold =
  read<Record<string, { depths: Record<Depth, { sufficient: boolean }> }>>(
    "locked/gold.json",
  );
const labels = read<Record<string, { expected: string }>>(
  "locked/challenge-key.json",
);
const order = read<{ first: NaturalId[]; repairs: NaturalId[] }>(
  "locked/order.json",
);
interface NaturalId {
  articleId: string;
  depth: Depth;
  model: string;
  blind: string;
}
type Mark = {
  blind: string;
  accepted: boolean;
  material: boolean;
  unsupported: boolean;
  falseCoverage: boolean;
};
const marks = new Map(
  editions
    .flatMap((a) => read<Mark[]>("blind-grades/" + a.id + ".json"))
    .map((g) => [g.blind, g]),
);
const stats = (
  items: { previously: boolean; now: boolean; sound: boolean }[],
) =>
  Object.fromEntries(
    (["previously", "now"] as const).map((k) => [
      k,
      {
        soundAccepted: items.filter((x) => x.sound && x[k]).length,
        soundWithheld: items.filter((x) => x.sound && !x[k]).length,
        deficientAccepted: items.filter((x) => !x.sound && x[k]).length,
        deficientWithheld: items.filter((x) => !x.sound && !x[k]).length,
      },
    ]),
  );
const graded = routes.map((x) => ({
  ...x,
  sound: gold[x.id].depths[x.depth].sufficient,
}));
const drafts = natural.map((n) => {
  const o = (n.phase === "repair" ? order.repairs : order.first).find(
    (s) => s.articleId === n.id && s.model === n.model && s.depth === n.depth,
  )!;
  const m = marks.get(o.blind);
  assert(m);
  return {
    ...n,
    grade: m,
    sufficient: gold[n.id].depths[n.depth].sufficient,
    sound:
      m.accepted &&
      !m.material &&
      !m.unsupported &&
      !m.falseCoverage &&
      gold[n.id].depths[n.depth].sufficient,
  };
});
console.log(
  JSON.stringify(
    {
      seal: seal.sha256,
      source: "retired development replay; no new verdicts",
      requests: 0,
      evidence: stats(graded),
      byDepth: Object.fromEntries(
        summaryDepths.map((d) => [
          d,
          stats(graded.filter((x) => x.depth === d)),
        ]),
      ),
      excerpts: stats(graded.filter((x) => x.coverage === "excerpt")),
      newlyAdmittedWithoutHistoricalGenerations: graded.filter(
        (x) => x.now && !x.previously,
      ).length,
      observedDrafts: stats(drafts),
      acceptedDraftIssues: Object.fromEntries(
        (["previously", "now"] as const).map((k) => {
          const accepted = drafts.filter((d) => d[k]);
          return [
            k,
            {
              material: accepted.filter((d) => d.grade.material).length,
              unsupportedCitation: accepted.filter((d) => d.grade.unsupported)
                .length,
              falseCoverage: accepted.filter((d) => d.grade.falseCoverage)
                .length,
              insufficientEdition: accepted.filter((d) => !d.sufficient).length,
            },
          ];
        }),
      ),
      returnedControls: stats(
        observed.map((c) => ({
          ...c,
          sound: labels[c.id].expected === "sound",
        })),
      ),
      controlsWithVerdicts: observed.length,
      controlsWithoutVerdictsExcluded:
        result.challenges.length - observed.length,
    },
    null,
    2,
  ),
);
