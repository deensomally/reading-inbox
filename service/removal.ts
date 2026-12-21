import { randomUUID } from "node:crypto";
import type { ReadingEdit } from "../shared/reading-sync.ts";
import type { Catalog } from "./catalog.ts";
import { FeedError } from "./types.ts";

// Field-level writes enter the same reader stream and hybrid journal as
// explicit archive actions. A missed reply must never re-archive an article
// the owner has since restored, or remove a reactivated subscription.
export function removePublication(
  catalog: Catalog,
  owner: string,
  feed: string,
  { operation, archive }: { operation: string; archive: boolean },
  shared: boolean,
) {
  const db = catalog.db;
  return catalog.transaction(() => {
    catalog.get(owner, feed);
    db.exec(`CREATE TABLE IF NOT EXISTS subscription_removals(
      owner TEXT NOT NULL, op TEXT NOT NULL, feed TEXT NOT NULL, archive INTEGER NOT NULL,
      PRIMARY KEY(owner,op))`);
    const previous = db
      .prepare("SELECT * FROM subscription_removals WHERE owner=? AND op=?")
      .get(owner, operation);
    if (previous && (previous.feed !== feed || !!previous.archive !== archive))
      throw new FeedError("changed_removal", "Confirm the removal again.", 409);
    if (!previous) {
      catalog.unsubscribe(owner, feed);
      db.prepare("INSERT INTO subscription_removals VALUES(?,?,?,?)").run(
        owner,
        operation,
        feed,
        Number(archive),
      );
      if (shared && archive) {
        const rows = db
          .prepare(
            `SELECT a.id,r.payload FROM articles a
          LEFT JOIN reading_fields r ON r.owner=? AND r.article_id=a.id AND r.field='archived'
          WHERE a.feed_id=?`,
          )
          .all(owner, feed);
        const put = db.prepare(
          "INSERT OR REPLACE INTO reading_fields(owner,article_id,field,payload) VALUES(?,?,'archived',?)",
        );
        const at = Date.now();
        for (const row of rows) {
          const old = row.payload && JSON.parse(String(row.payload));
          if (old?.value) continue;
          const edit: ReadingEdit = {
            field: "archived",
            value: true,
            clock: (old?.clock ?? 0) + 1,
            at,
            op: randomUUID(),
          };
          put.run(owner, row.id, JSON.stringify(edit));
        }
      }
    }
    // Standalone readers without a shared reading stream archive locally.
    // The portable source hash survives URL aliases and title changes.
    return !shared && archive
      ? {
          sourceRef: db
            .prepare("SELECT source_ref FROM portable_sources WHERE feed_id=?")
            .get(feed)!.source_ref,
        }
      : {};
  });
}
