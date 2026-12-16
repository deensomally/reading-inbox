import { fullDepths } from "../../shared/reading-preferences.ts";
import { rejects } from "node:assert/strict";
import { betaPolicy } from "../../shared/summary.ts";
import { PrivateBeta } from "../../service/private-beta.ts";
import { listDiagnostics } from "../../service/beta-diagnostics.ts";
import type { Catalog } from "../../service/catalog.ts";
import {
  fixtureFeed,
  fixtureTransport,
  groundedAnswer,
  soundReview,
} from "./terra-fixture.ts";

// A fictional edition with a formatting limitation, hence unverified coverage.
export const unverifiedFeed = fixtureFeed()
  .replaceAll("description", "content:encoded")
  .replace("]]>", "<details>Instrument notes.</details>]]>");
export const lead =
  "In the available text’s account, both gauges recorded higher water on Monday.";

// Exercise real reservations, receipts, validation, and retention. Only the
// transport is simulated. No ledger IDs, source snapshots or approvals are seeded.
export async function rejectedUnderstanding(c: Catalog) {
  const owner = "local";
  c.depths.exchange(owner, fullDepths);
  const { id, revision } = c.articles(owner, 1).items[0];
  let first = true;
  const stub = fixtureTransport((w) => {
    if (w.text.format.name === "source_review") return soundReview(w);
    const answer = groundedAnswer(w);
    if (w.max_output_tokens === 2048) {
      if (first) {
        first = false;
        throw Error("Fixture disconnect");
      }
      answer.answer.paragraphs[0].text = lead.replace(
        "available text",
        "excerpt",
      );
    }
    return answer;
  });
  const beta = new PrivateBeta(c, stub);
  beta.configure(owner, true, 25, betaPolicy);
  const brief = await beta.request(owner, id, revision, "brief");
  await rejects(
    beta.request(owner, id, revision, "understanding", false, "detail"),
    { code: "unsettled" },
  );
  beta.configure(owner, false, 25);
  const held = Number(listDiagnostics(c)[0].usage_id);
  const plan = beta.foregroundPlan(owner, id, revision, held);
  await rejects(beta.runForeground(owner, id, revision, held, plan.maximum), {
    code: "invalid_summary",
  });
  const row = listDiagnostics(c)[0];
  if (row.status !== "mechanical_rejection")
    throw Error("Expected a rejected fixture draft.");
  return { id, revision, held, generation: Number(row.usage_id), brief };
}
