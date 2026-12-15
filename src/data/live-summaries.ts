import { readDepths, syncDepths } from "./reading-preferences";
import {
  acceptSnapshots,
  readingRequest,
  ReadingRejection,
} from "./summary-order";
import { depthKey, rememberSummary, engineKey } from "./summary-cache";
import { displayableSummary, readableEdition } from "../../shared/edition";
import { ServiceError, type BrowserSession } from "./connection";
import type { LiveLibrary } from "./live-library";
import type { Article } from "./model";
import {
  summaryDepths,
  type StageSummary,
  type Depth,
  type DepthIntent,
} from "../../shared/summary";
export async function liveStageSummary(
  db: LiveLibrary,
  session: Pick<BrowserSession, "request">,
  a: Article,
  depth: Depth,
  offline: boolean,
  intent?: DepthIntent,
  openedAt?: number,
): Promise<StageSummary> {
  let clock = openedAt;
  async function permitted() {
    const current = await db.articles.get(a.id);
    if (
      !current ||
      current.sourceKey !== a.sourceKey ||
      !readableEdition(current) ||
      current.coverage !== a.coverage ||
      current.bodyHash !== a.bodyHash ||
      !current.permissions.summarise ||
      !current.permissions.display ||
      !current.permissions.retain
    )
      throw Error(
        "This edition has no permitted text for a summary. Check for deliveries or read Original.",
      );
    // This is the last awaited check before dispatch. A different tab
    // can switch off an option while a large edition is being read.
    if (depth !== "essence") {
      const { choices } = await readDepths(db);
      const choice = choices[depth];
      if (!choice.enabled || (clock !== undefined && choice.clock !== clock))
        throw new ServiceError(
          409,
          "depth_disabled",
          "Reading preferences changed. Return to Essence or Original.",
        );
      clock = choice.clock;
    }
  }
  await permitted();
  let unavailable: ServiceError | undefined;
  if (!offline) {
    try {
      if (depth !== "essence" && (await readDepths(db)).pending) {
        await syncDepths(db, session);
        await permitted();
      }
      const { value: result, snapshot } = await readingRequest<StageSummary>(
        db,
        session,
        "articles/" + encodeURIComponent(a.sourceKey) + "/summary",
        {
          revision: a.bodyHash,
          depth,
          ...(clock !== undefined && { depthClock: clock }),
          ...(intent === "cached" && { cachedOnly: true }),
          ...(intent === "detail" && { moreDetail: true }),
        },
        permitted,
      );
      if (
        !displayableSummary(
          result,
          a.bodyHash,
          a.coverage,
          depth,
          a.blocks.length,
        )
      )
        throw Error("The summary could not be verified against this edition.");
      return await db.transaction(
        "rw",
        db.meta,
        db.articles,
        db.summaries,
        db.summaryConfig,
        async () => {
          await permitted();
          const key = depthKey(a.id, depth);
          const {
            accepted: [keep],
          } = await acceptSnapshots(db, [{ key, snapshot }]);
          if (!keep) {
            const current = (await db.summaries.get(key))?.summary;
            if (
              displayableSummary(
                current,
                a.bodyHash,
                a.coverage,
                depth,
                a.blocks.length,
              )
            )
              return current;
            throw Error("The collector changed. Reopen this reading.");
          }
          await db.summaryConfig.put({ id: "active", engine: result.engine });
          await rememberSummary(db, a.id, result);
          return result;
        },
      );
    } catch (e) {
      if (
        e instanceof ServiceError &&
        (e.status === 0 ||
          [
            "disabled",
            "budget",
            "key_missing",
            "local_only",
            "cache_miss",
          ].includes(e.code))
      ) {
        if (e.status !== 0) unavailable = e;
      } else {
        if (
          e instanceof ReadingRejection &&
          ["ineligible", "edition_changed", "not_found"].includes(e.code)
        )
          await db.transaction(
            "rw",
            db.meta,
            db.articles,
            db.summaries,
            async () => {
              // A later delivery may have replaced this edition (or remapped
              // its service id) while the rejected request was in flight.
              const current = await db.articles.get(a.id);
              if (
                current?.sourceKey === a.sourceKey &&
                current?.bodyHash === a.bodyHash
              ) {
                // Reject outstanding older successes as well as removing any
                // stale cache. Preserve each newer, reconfirmed depth.
                const { accepted } = await acceptSnapshots(
                  db,
                  summaryDepths.map((d) => ({
                    key: depthKey(a.id, d),
                    snapshot: e.snapshot,
                  })),
                );
                const rows = db.summaries.where("articleId").equals(a.id);
                if (accepted.every(Boolean)) await rows.delete();
                else
                  await rows
                    .filter(
                      (row) =>
                        !!row.summary &&
                        accepted[summaryDepths.indexOf(row.summary.depth)],
                    )
                    .delete();
              }
            },
          );
        throw e;
      }
    }
  }
  return db.transaction(
    "r",
    db.meta,
    db.articles,
    db.summaries,
    db.summaryConfig,
    async () => {
      await permitted();
      const config = await db.summaryConfig.get("active");
      const recent = await db.summaries.get(depthKey(a.id, depth));
      let hit = displayableSummary(
        recent?.summary,
        a.bodyHash,
        a.coverage,
        depth,
      )
        ? recent
        : config && a.coverage !== "missing"
          ? await db.summaries.get(
              engineKey(a.id, {
                revision: a.bodyHash,
                coverage: a.coverage,
                depth,
                engine: config.engine,
              }),
            )
          : undefined;
      if (
        !displayableSummary(
          hit?.summary,
          a.bodyHash,
          a.coverage,
          depth,
          a.blocks.length,
        )
      )
        hit = await db.summaries
          .where("articleId")
          .equals(a.id)
          .filter((row) =>
            displayableSummary(
              row.summary,
              a.bodyHash,
              a.coverage,
              depth,
              a.blocks.length,
            ),
          )
          .first();
      if (
        !displayableSummary(
          hit?.summary,
          a.bodyHash,
          a.coverage,
          depth,
          a.blocks.length,
        )
      )
        throw (
          unavailable ??
          Error(
            "This depth is not cached. Reconnect to the feed service, or read the retained Original.",
          )
        );
      return hit.summary;
    },
  );
}
