import { DatabaseSync } from "node:sqlite";
import { settings } from "../../service/config.ts";
import { plan, used } from "../../service/preparation-store.ts";

// Older samples record elapsed phases and a shared terminal error code.
// No text, keys, article identity or model replies are available in this table.
export function history(
  path = settings().database,
  owner = process.env.READING_BOX_PROFILE ?? "local",
) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=4000; BEGIN");
    const { options } = plan(db, owner);
    const remainingMs = Math.max(
      0,
      60000 * options.minutes - used(db, Date.now()),
    );
    const rows = db
      .prepare(
        `SELECT outcome,generate,shorten,review FROM preparation_samples
      WHERE owner=? AND outcome!='foreground' ORDER BY seq DESC LIMIT 200`,
      )
      .all(owner);
    const counts = {
      accepted: 0,
      unsupportedWithReviewTime: 0,
      unsupportedNoReviewTime: 0,
      invalidSummary: 0,
      invalidReview: 0,
      contextLimit: 0,
      other: 0,
    };
    let generateMs = 0,
      reviewMs = 0,
      shortenMs = 0;
    for (const row of rows) {
      generateMs += Number(row.generate);
      reviewMs += Number(row.review);
      shortenMs += Number(row.shorten);
      switch (row.outcome) {
        case "accepted":
          counts.accepted++;
          break;
        case "unsupported_claim":
          if (Number(row.review) > 0) counts.unsupportedWithReviewTime++;
          else counts.unsupportedNoReviewTime++;
          break;
        case "invalid_summary":
          counts.invalidSummary++;
          break;
        case "invalid_review":
          counts.invalidReview++;
          break;
        case "source_limit":
          counts.contextLimit++;
          break;
        default:
          counts.other++;
      }
    }
    return {
      recordedSamples: rows.length,
      counts,
      generateMs,
      reviewMs,
      shortenMs,
      remainingMs,
    };
  } finally {
    db.close();
  }
}
