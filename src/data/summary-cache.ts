import type { StageSummary } from "../../shared/summary";
import type { Library } from "./store";

export const depthKey = (id: string, depth: string) =>
  JSON.stringify(["last-summary", id, depth]);
export const engineKey = (
  id: string,
  s: Pick<StageSummary, "revision" | "coverage" | "depth" | "engine">,
) =>
  JSON.stringify([
    "subscription-summary",
    id,
    s.revision,
    s.coverage,
    s.depth,
    s.engine,
  ]);

// The last-read pointer can change engines. Preserve the previous result for this
// edition before replacing it. Delivery invalidation still owns all rows by articleId.
export async function rememberSummary(
  db: Library,
  articleId: string,
  summary: StageSummary,
) {
  const key = depthKey(articleId, summary.depth);
  const old = await db.summaries.get(key);
  if (
    old?.summary &&
    old.summary.engine !== summary.engine &&
    old.summary.revision === summary.revision &&
    old.summary.coverage === summary.coverage
  )
    await db.summaries.put({ ...old, key: engineKey(articleId, old.summary) });
  await db.summaries.put({
    key,
    articleId,
    summary,
    paragraphs: summary.paragraphs,
  });
}
