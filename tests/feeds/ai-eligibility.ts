// Reassess the original public cohort without generating a single summary.
import { readFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { Catalog } from "../../service/catalog.ts";
import { Poller } from "../../service/poller.ts";
import { digest, FeedError } from "../../service/types.ts";
import {
  simulatedProvider,
  summaryInput,
} from "../../service/summary-provider.ts";
const group: { name: string; feed: string; ids: string[] }[] = JSON.parse(
  readFileSync(new URL("./milestone7b-cohort.json", import.meta.url), "utf8"),
);
const total = {
  sample: 0,
  observed: 0,
  local: 0,
  external: 0,
  withinInputLimit: 0,
  partial: 0,
};
for (const { name, feed, ids } of group) {
  const db = new Catalog(":memory:");
  const poller = new Poller(db);
  const remaining = new Set(ids);
  const counts = {
    sample: ids.length,
    observed: 0,
    local: 0,
    external: 0,
    withinInputLimit: 0,
    partial: 0,
  };
  // The same publisher identifiers also appear in these longer-lived official feeds.
  const feeds = [feed];
  if (name === "USGS") feeds.push(feed.replace("_week.atom", "_month.atom"));
  if (name === "Simon Willison")
    feeds.push(
      "https://simonwillison.net/tags/psf.atom",
      "https://simonwillison.net/tags/yonkers-rising.atom",
    );
  try {
    for (const url of feeds) {
      if (!remaining.size) break;
      const sub = await poller.subscribe("evaluation", url);
      const matches = db.db
        .prepare("SELECT id,metadata FROM articles WHERE feed_id=?")
        .all(sub.subscription.id);
      for (const row of matches) {
        const m = JSON.parse(String(row.metadata));
        if (!m.sourceId || !remaining.delete(digest(m.sourceId))) continue;
        if (m.pageCandidate) {
          await pause(1000);
          await poller.original("evaluation", String(row.id));
        }
        const a = db.article("evaluation", String(row.id));
        counts.observed++;
        if (
          a.withdrawn ||
          !a.permissions.display ||
          !a.permissions.retain ||
          !a.paragraphs.length ||
          !a.permissions.summarise
        )
          continue;
        counts.local++;
        if (a.permissions.externalAI) counts.external++;
        if (a.coverage !== "complete") counts.partial++;
        if (
          simulatedProvider().inputTokens(
            summaryInput(a.paragraphs, "essence", a.coverage),
          ) <= 32000
        )
          counts.withinInputLimit++;
      }
    }
  } catch (e) {
    console.log(
      "Eligibility check interrupted",
      name,
      e instanceof FeedError ? e.code : "service_error",
    );
  } finally {
    await poller.stop();
    db.close();
  }
  console.log(
    "AI_ELIGIBILITY",
    JSON.stringify({ name, ...counts, unobserved: remaining.size }),
  );
  for (const k of Object.keys(total) as (keyof typeof total)[])
    total[k] += counts[k];
}
console.log("AI_ELIGIBILITY_TOTAL", JSON.stringify(total));
if (process.env.GITHUB_ACTIONS)
  console.log(
    "::notice title=Milestone 7B cohort eligibility::" + JSON.stringify(total),
  );
if (!total.observed) process.exitCode = 1;
