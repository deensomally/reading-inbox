import type { DatabaseSync } from "node:sqlite";
import {
  preparationDefaults,
  type PreparationOptions,
} from "../shared/preparation.ts";
import {
  qwenEngine,
  qwenEssenceEngine,
  extractPrefix,
} from "../shared/summary.ts";

// Additive and local, like reading_fields. No changes to the delivery journal,
// model opt-in, hybrid outbox, cache keys, paid ledger or browser credentials.
export function installPreparation(db: DatabaseSync) {
  db.exec(`
    CREATE INDEX IF NOT EXISTS inbox_priority ON essence_jobs(owner, priority DESC, article_id);
    CREATE TABLE IF NOT EXISTS preparation_migrations (name TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS continuous_failures (
      article_id TEXT PRIMARY KEY REFERENCES articles(id) ON DELETE CASCADE,
      change_seq INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS preparation_options (
      owner TEXT PRIMARY KEY, value TEXT NOT NULL, fresh_after INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS preparation_window (
      owner TEXT NOT NULL, view TEXT NOT NULL, article_id TEXT NOT NULL REFERENCES articles(id),
      change_seq INTEGER NOT NULL, expires INTEGER NOT NULL, rank INTEGER NOT NULL,
      PRIMARY KEY(owner,view,article_id));
    CREATE INDEX IF NOT EXISTS window_lookup ON preparation_window(article_id,change_seq);
    CREATE TABLE IF NOT EXISTS manual_batch(
      owner TEXT PRIMARY KEY, id TEXT NOT NULL, requested INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS manual_editions(
      owner TEXT NOT NULL, rank INTEGER NOT NULL, article_id TEXT NOT NULL REFERENCES articles(id),
      change_seq INTEGER NOT NULL, revision TEXT NOT NULL,
      outcome TEXT CHECK(outcome IN ('ready','skipped','cancelled')),
      PRIMARY KEY(owner,rank), UNIQUE(owner,article_id));
    CREATE TABLE IF NOT EXISTS preparation_days (
      day INTEGER PRIMARY KEY, ms INTEGER NOT NULL CHECK(ms>=0));
    CREATE TABLE IF NOT EXISTS preparation_worker (
      slot INTEGER PRIMARY KEY CHECK(slot=1), owner TEXT NOT NULL, lease TEXT NOT NULL,
      expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS preparation_samples (
      seq INTEGER PRIMARY KEY, owner TEXT NOT NULL, finished INTEGER NOT NULL,
      outcome TEXT NOT NULL, generate INTEGER NOT NULL, shorten INTEGER NOT NULL, review INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS sample_owner ON preparation_samples(owner,seq);
    CREATE TRIGGER IF NOT EXISTS drop_old_window AFTER INSERT ON essence_jobs BEGIN
      DELETE FROM preparation_window WHERE article_id=NEW.article_id AND change_seq != NEW.change_seq;
    END;
  `);
  // A PR 32 quote may occupy the current key. Release only its job here.
  // The original remains available until a generated result replaces it.
  const upgraded = db
    .prepare(
      "INSERT OR IGNORE INTO preparation_migrations(name) VALUES('generated-essence-v1')",
    )
    .run();
  if (upgraded.changes) {
    db.prepare(
      `UPDATE essence_jobs SET preview=NULL,attempts=0,due=0,reason=NULL
      WHERE lease IS NULL AND preview IS NOT NULL AND json_valid(preview)
      AND json_extract(preview,'$.engine')=? AND json_extract(preview,'$.depth')='essence'
      AND instr(json_extract(preview,'$.paragraphs[0]'),?)=1`,
    ).run(qwenEssenceEngine, extractPrefix);
    // Let the latest-100 scheduler retry last release's stopped editions
    // once. A failed new attempt remains stopped across restarts.
    db.exec(`DELETE FROM continuous_failures WHERE article_id IN (
       SELECT article_id FROM essence_jobs WHERE reason IN
       ('unsupported_claim','invalid_summary','invalid_review','source_limit','insufficient_evidence'))`);
  }
}

export function tableExists(db: DatabaseSync, table: string) {
  return !!db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
    .get(table);
}
export function preferences(db: DatabaseSync, owner: string) {
  const value = db
    .prepare("SELECT value FROM settings WHERE name=?")
    .get("qwen/" + owner);
  const p = value && JSON.parse(String(value.value));
  return {
    enabled: p?.engine === qwenEngine && p.enabled === true,
    after: Number(p?.after ?? 0),
    generation: String(p?.generation ?? ""),
  };
}
export function plan(db: DatabaseSync, owner: string) {
  const row = tableExists(db, "preparation_options")
    ? db.prepare("SELECT * FROM preparation_options WHERE owner=?").get(owner)
    : undefined;
  const options: PreparationOptions = row
    ? JSON.parse(String(row.value))
    : { ...preparationDefaults };
  const pref = preferences(db, owner);
  return {
    ...pref,
    options,
    freshAfter: Math.max(pref.after, Number(row?.fresh_after ?? 0)),
  };
}
export function scheduled(options: PreparationOptions, time: number) {
  if (!options.hours) return true;
  const { start, end } = options.hours,
    hour = new Date(time).getHours();
  return start < end
    ? hour >= start && hour < end
    : hour >= start || hour < end;
}

export const day = (ms: number) => Math.floor(ms / 86400000);
export function used(db: DatabaseSync, now: number) {
  return Number(
    db.prepare("SELECT ms FROM preparation_days WHERE day=?").get(day(now))
      ?.ms ?? 0,
  );
}
export const stopped = Number.MAX_SAFE_INTEGER;
export const attemptLimit = 4;
export const leaseTime = 300000;
export const preparationError = "Local preparation was interrupted.";

// Finite on the wire for older paired clients. The worker uses no daily
// cutoff in continuous mode. Keep the user's previous cap for switching back.
export function remaining(options: PreparationOptions, spent: number) {
  return options.continuous
    ? Number.MAX_SAFE_INTEGER
    : Math.max(0, options.minutes * 60000 - spent);
}

// Rank the actual inbox before filtering by job status. Publication time
// falls back to receipt time in essence_jobs.priority, just as in the PWA.
export function latestInbox(db: DatabaseSync) {
  const archive = tableExists(db, "reading_fields")
    ? `AND NOT EXISTS (
    SELECT 1 FROM reading_fields r WHERE r.owner=j.owner AND r.article_id=j.article_id
    AND r.field='archived' AND json_extract(r.payload,'$.value')=1)`
    : "";
  return `SELECT j.article_id, j.priority FROM essence_jobs j
    JOIN articles a ON a.id=j.article_id JOIN feeds f ON f.id=a.feed_id
    WHERE j.owner=? AND f.active=1 ${archive}
    ORDER BY j.priority DESC,j.article_id LIMIT 100`;
}
