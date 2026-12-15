import { DatabaseSync } from "node:sqlite";
import { createInterface } from "node:readline";
import { settings } from "./config.ts";
import { essenceInventory } from "./essence-inventory.ts";
import { preparationDefaults } from "../shared/preparation.ts";

const titles: string[] = [];
const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== "--match"))
  throw Error("Use --match to enter private title fragments on this computer.");
if (args.length) {
  console.error(
    "Enter one title fragment per line, then a blank line. The report uses line numbers only.",
  );
  const rl = createInterface({ input: process.stdin, terminal: false });
  for await (const line of rl) {
    if (!line.trim() || titles.length >= 20) break;
    titles.push(line.trim());
  }
  rl.close();
}
const owner = process.env.READING_BOX_PROFILE ?? "local";
const db = new DatabaseSync(settings().database, { readOnly: true });
try {
  db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=4000; BEGIN");
  const report = await essenceInventory(db, owner, Date.now(), titles);
  db.exec("ROLLBACK");
  const { measured, arrivals } = report;
  const estimate = (seconds: number) => ({
    secondsPerAttempt: seconds,
    freshMinutesPerDay:
      arrivals.activeEligiblePerDay === null
        ? null
        : Number(((seconds * arrivals.activeEligiblePerDay) / 60).toFixed(2)),
    initialMinutes: Number(
      ((seconds * preparationDefaults.initial) / 60).toFixed(2),
    ),
    batchMinutes: Number(
      ((seconds * preparationDefaults.batch) / 60).toFixed(2),
    ),
    attemptsPerDefaultDay: Math.floor(
      (preparationDefaults.minutes * 60) / seconds,
    ),
  });
  console.log(
    JSON.stringify(
      {
        ...report,
        titleMatches: titles.map(
          (_, i) => report.matches.filter((m) => m.match === i + 1).length,
        ),
        workload:
          measured && measured.attempts >= 5 && measured.meanAttemptMs > 0
            ? estimate(measured.meanAttemptMs / 1000)
            : null,
        illustrativeScenarios: [10, 20, 40].map(estimate),
        interpretation: [
          "Snapshot of recorded editions and rights. No fetch, model call or publisher recheck.",
          "Accepted counts distinct current, permitted Essences only. A validation refusal does not remove source eligibility.",
          "No matching title means no identification. Multiple matches are ambiguous. Reasons reflect current records only.",
          "UTC rates include zero days and exclude partial endpoints and the earliest first-seen batch of every feed. This can exclude genuine first arrivals.",
          "Eligibility uses retained editions today. Offline gaps, unobserved entries and past revisions cannot be reconstructed.",
          "Timings cover recorded background attempts only. No timing means unknown. Workload excludes extra revisions and retries. Scenarios are illustrative, before cache reuse.",
        ],
      },
      null,
      2,
    ),
  );
} finally {
  db.close();
}
