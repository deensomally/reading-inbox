import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

// Only needed while a reader uses the optional whole-library filter. Track
// the latest change per edition id, never a second copy of its text. The
// TEMP journal shares the cache transaction and vanishes on close. A server
// restart, restore, or commit on another connection invalidates old cursors.
export function essenceIndex(db: DatabaseSync) {
  const session = randomUUID();
  db.exec(`
    CREATE TEMP TABLE IF NOT EXISTS changed_essences(
      owner TEXT, seq INTEGER, article_id TEXT UNIQUE, PRIMARY KEY(owner,seq)
    );
  `);
  for (const event of ["INSERT", "UPDATE", "DELETE"]) {
    const row = event === "DELETE" ? "OLD" : "NEW";
    db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS note_essence_${event} AFTER ${event} ON main.ai_cache
      WHEN json_valid(${row}.result) AND json_extract(${row}.result,'$.depth')='essence' BEGIN
      INSERT OR REPLACE INTO changed_essences
      SELECT f.owner,1+coalesce((SELECT max(seq) FROM changed_essences WHERE owner=f.owner),0),a.id
      FROM articles a JOIN feeds f ON f.id=a.feed_id WHERE a.id=${row}.article_id;
    END;`);
  }
  const head = db.prepare(
    "SELECT coalesce(max(seq),0) n FROM changed_essences WHERE owner=?",
  );
  const version = db.prepare("PRAGMA data_version");
  const delta = db.prepare(
    "SELECT article_id id FROM changed_essences WHERE owner=? AND seq>? AND article_id>? ORDER BY article_id LIMIT 65",
  );
  const all = db.prepare(`SELECT DISTINCT c.article_id id FROM ai_cache c
    JOIN articles a ON a.id=c.article_id JOIN feeds f ON f.id=a.feed_id
    WHERE f.owner=? AND c.article_id>? AND json_extract(c.result,'$.depth')='essence'
    ORDER BY c.article_id LIMIT 65`);
  return (owner: string, after = "", since?: string) => {
    const prefix = session + "/" + version.get()!.data_version + "/";
    const high = Number(head.get(owner)!.n);
    const offset = since?.startsWith(prefix)
      ? Number(since.slice(prefix.length))
      : -1;
    const rows =
      Number.isSafeInteger(offset) && offset >= 0 && offset <= high
        ? delta.all(owner, offset, after)
        : all.all(owner, after);
    const ids = rows.slice(0, 64).map((r) => String(r.id));
    return {
      ids,
      after: rows.length > 64 ? ids.at(-1) : undefined,
      cursor: prefix + high,
    };
  };
}
