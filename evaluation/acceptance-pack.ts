// Create a private, offline packet for independent curation and blinded scoring.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { summaryDepths } from "../shared/summary.ts";
import { blockBudget } from "./acceptance-budget.ts";

const project = fileURLToPath(new URL("../", import.meta.url));
const output = process.argv[2];
if (!output)
  throw Error(
    "Supply a new private directory outside the checkout for block A.",
  );
const destination = resolve(output),
  rel = relative(project, destination);
if (!(rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)))
  throw Error("Choose a private directory outside the checkout.");
const fingerprint = (name: string) =>
  createHash("sha256")
    .update(readFileSync(join(project, name)))
    .digest("hex");
const files = [
  "docs/SUMMARY_ACCEPTANCE.md",
  "service/claim-review.ts",
  "service/depth-evidence.ts",
  "service/grounded-summary.ts",
  "service/summary-provider.ts",
  "shared/edition.ts",
  "shared/summary.ts",
  "evaluation/acceptance-budget.ts",
  "evaluation/acceptance-decision.ts",
  "evaluation/acceptance-pack.ts",
];
const worklist = [
  "technology",
  "AI",
  "science",
  "philosophy",
  "psychology",
  "long-form opinion",
].flatMap((topic, i) =>
  ["complete", "excerpt"].map((coverage, j) => ({
    id: "A" + String(2 * i + j + 1).padStart(2, "0"),
    topic,
    coverage,
    canonicalWork: null,
    sourceRevision: null,
    attribution: null,
    processingBasisBothLegs: null,
    priorCorporaOverlapCheck: null,
    deliveredPassages: null,
    deliveredHash: null,
  })),
);
const slots = worklist.flatMap(({ id }) =>
  summaryDepths.map((depth) => ({
    id,
    depth,
    sufficient: null,
    result: "pending",
    editorial: null,
  })),
);
const controls = summaryDepths.flatMap((depth) =>
  Array.from({ length: 4 }, (_, n) =>
    [true, false].map((sound) => ({
      pair: [depth, n + 1].join("-"),
      depth,
      sound,
      result: "pending",
    })),
  ).flat(),
);
const manifest = {
  stage: "A",
  state: "protocol prepared; corpus and editorial key pending",
  configuration: "gpt-6.1-terra / medium, separate contexts",
  budget: blockBudget(),
  protocolFiles: Object.fromEntries(
    files.map((name) => [name, fingerprint(name)]),
  ),
  corpusSeal: null,
  answerKeySeal: null,
  assignmentSeal: null,
};
mkdirSync(destination, { mode: 0o700 });
function write(name: string, value: unknown) {
  writeFileSync(
    join(destination, name),
    JSON.stringify(value, null, 2) + "\n",
    { mode: 0o600, flag: "wx" },
  );
}
write("protocol.json", manifest);
write("worklist.private.json", worklist);
write("scorecard.private.json", { slots, controls });
writeFileSync(
  join(destination, "README.md"),
  [
    "# Independent acceptance block A",
    "",
    "This packet fixes the protocol and contains no articles, model responses or paid transport.",
    "The independent curator fills the worklist with fresh works and documents rights and novelty. A separate reader seals each depth’s sufficiency, essential caveats, references and reason in a private key. Do not assign gold from the quotas. Replace an unsuitable selection before sealing and record why.",
    "Prepare one sound and one faulty grounded draft per matched pair. Check their format and exact anchors. Seal articles, drafts, keys and randomised assignments before any request. The generator receives only the permitted edition. The verifier sees the permitted edition and anonymous draft. Keep this folder and its labelled control assignments away from both.",
    "Use opaque trial IDs for the independent editorial reviewer. Join the returned marks to the private scorecard after review. The blockDecision function takes the completed slots and controls. Source coverage, counts and results are defined in docs/SUMMARY_ACCEPTANCE.md.",
    "An empty scorecard carries no acceptance evidence. A paid run requires owner approval and a metered evaluation ledger.",
  ].join("\n\n") + "\n",
  { mode: 0o600, flag: "wx" },
);
console.log(
  "Prepared 12 work slots, 36 natural depth decisions and 12 matched pairs. Paid requests: 0.",
);
