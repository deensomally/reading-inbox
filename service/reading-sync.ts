import { randomUUID } from "node:crypto";
import {
  batchSize,
  fieldKey,
  mergeReading,
  readingStages,
  type ReadingBatch,
  type ReadingPage,
  type ReadingEdit,
} from "../shared/reading-sync.ts";
import type { Catalog } from "./catalog.ts";

const integer = {
  type: "integer",
  minimum: 0,
  maximum: Number.MAX_SAFE_INTEGER,
};
const stage = { enum: readingStages };
function shape(properties: Record<string, unknown>, optional: string[] = []) {
  return {
    type: "object",
    additionalProperties: false,
    required: Object.keys(properties).filter((k) => !optional.includes(k)),
    properties,
  };
}
const version = {
  clock: { ...integer, maximum: 1_000_000_000 },
  at: { ...integer, maximum: 8640000000000000 },
  op: { type: "string", format: "uuid" },
};
export const readingSchema = shape(
  {
    anchor: { type: "string", format: "uuid" },
    cursor: integer,
    updates: {
      type: "array",
      maxItems: batchSize,
      items: shape({
        articleId: { type: "string", format: "uuid" },
        edit: {
          oneOf: [
            shape({
              ...version,
              field: { enum: ["saved", "archived"] },
              value: { type: "boolean" },
            }),
            shape(
              {
                ...version,
                field: { const: "progress" },
                opened: { type: "boolean" },
                publisherOpened: { type: "boolean" },
                deepest: stage,
                lastStage: stage,
              },
              ["deepest", "lastStage"],
            ),
            shape(
              {
                ...version,
                field: { const: "position" },
                stage,
                top: { type: "number", minimum: 0, maximum: 1e9 },
                fraction: { type: "number", minimum: 0, maximum: 1 },
                revision: { type: "string", pattern: "^[a-f0-9]{64}$" },
              },
              ["fraction"],
            ),
          ],
        },
      }),
    },
  },
  ["anchor"],
);

type Row = { seq: number; article_id: string; payload: string };
export class ReadingSync {
  private catalog: Catalog;
  constructor(catalog: Catalog) {
    this.catalog = catalog;
    // A compact change stream. Replacing a field allocates a new sequence
    // number, so even a long offline interval needs only its latest value.
    catalog.db.exec(`CREATE TABLE IF NOT EXISTS reading_fields(
      seq INTEGER PRIMARY KEY AUTOINCREMENT,owner TEXT NOT NULL,
      article_id TEXT NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
      field TEXT NOT NULL,payload TEXT NOT NULL,UNIQUE(owner,article_id,field));
      CREATE INDEX IF NOT EXISTS reading_updates ON reading_fields(owner,seq);
      CREATE TABLE IF NOT EXISTS reading_anchors(
        issued INTEGER PRIMARY KEY, owner TEXT NOT NULL, seq INTEGER NOT NULL,
        anchor TEXT NOT NULL, UNIQUE(owner,seq));
      CREATE INDEX IF NOT EXISTS reading_issued ON reading_anchors(owner,issued)`);
  }
  private anchor(owner: string, cursor: number) {
    const db = this.catalog.db;
    const row = db
      .prepare("SELECT anchor FROM reading_anchors WHERE owner=? AND seq=?")
      .get(owner, cursor);
    if (row) return String(row.anchor);
    const anchor = randomUUID();
    db.prepare(
      "INSERT INTO reading_anchors(owner,seq,anchor) VALUES(?,?,?)",
    ).run(owner, cursor, anchor);
    // Bound these metadata-only checkpoints per profile. An expired anchor
    // costs a compact field replay, never loss of edits or an article reload.
    db.prepare(
      `DELETE FROM reading_anchors WHERE owner=? AND issued<=(
      SELECT issued FROM reading_anchors WHERE owner=? ORDER BY issued DESC LIMIT 1 OFFSET 512)`,
    ).run(owner, owner);
    return anchor;
  }
  exchange(
    owner: string,
    { cursor, updates, anchor }: ReadingBatch,
  ): ReadingPage {
    const db = this.catalog.db;
    return this.catalog.transaction(() => {
      // Check before uploads can advance a rolled-back stream past the
      // caller's cursor. A restored database can reuse the same sequence
      // numbers for entirely different changes, even beyond the old cursor.
      const reset =
        cursor > 0 &&
        (!db
          .prepare(
            "SELECT 1 FROM reading_fields WHERE owner=? AND seq>=? LIMIT 1",
          )
          .get(owner, cursor) ||
          (anchor !== undefined &&
            !db
              .prepare(
                "SELECT 1 FROM reading_anchors WHERE owner=? AND seq=? AND anchor=?",
              )
              .get(owner, cursor, anchor)));
      if (reset) cursor = 0;
      const acknowledged: string[] = [];
      const belongs = db.prepare(
        "SELECT 1 FROM articles a JOIN feeds f ON a.feed_id=f.id WHERE a.id=? AND f.owner=?",
      );
      const find = db.prepare(
        "SELECT seq,article_id,payload FROM reading_fields WHERE owner=? AND article_id=? AND field=?",
      );
      const put = db.prepare(
        "INSERT OR REPLACE INTO reading_fields(owner,article_id,field,payload) VALUES(?,?,?,?) RETURNING seq,article_id,payload",
      );
      const rows = new Map<number, Row>();
      for (const { articleId, edit } of updates) {
        // Metadata-only restores can refer to a different collector's UUID.
        // Never accept such data or disclose another profile's record.
        if (!belongs.get(articleId, owner)) continue;
        const key = fieldKey(edit);
        const old = find.get(owner, articleId, key) as Row | undefined;
        const prev: ReadingEdit | undefined = old && JSON.parse(old.payload);
        const next = mergeReading(prev, edit);
        const row =
          old && next === prev
            ? old
            : (put.get(owner, articleId, key, JSON.stringify(next)) as Row);
        // Echo even a rejected stale write, independently of the pull cursor.
        rows.set(row.seq, row);
        acknowledged.push(edit.op);
      }
      const page = db
        .prepare(
          "SELECT seq,article_id,payload FROM reading_fields WHERE owner=? AND seq>? ORDER BY seq LIMIT ?",
        )
        .all(owner, cursor, batchSize + 1) as Row[];
      const more = page.length > batchSize;
      for (const r of page.slice(0, batchSize)) {
        rows.set(r.seq, r);
        cursor = r.seq;
      }
      return {
        ...(reset && { reset: true }),
        ...(cursor > 0 && { anchor: this.anchor(owner, cursor) }),
        ...(acknowledged.length > 0 && { acknowledged }),
        cursor,
        more,
        items: [...rows.values()]
          .sort((a, b) => a.seq - b.seq)
          .map((r) => ({
            seq: r.seq,
            articleId: r.article_id,
            edit: JSON.parse(r.payload),
          })),
      };
    });
  }
}
