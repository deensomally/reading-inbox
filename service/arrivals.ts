import { attemptLimit, stopped } from "./preparation-store.ts";
import type { DatabaseSync } from "node:sqlite";
import { originalText } from "../shared/original.ts";
import { digest, type Entry } from "./types.ts";

// Delivery sequences also advance on policy and metadata changes. Retain
// the qualifying event separately from the current job and its lease.
export type Origin = { initial: boolean; fresh: boolean };

// Old releases lack explicit provenance. Use the earliest recorded change
// (never a later metadata refresh), excluding the first observed cohort
// and the first cohort following the recorded subscription gap. The same
// query serves the older database in the read-only diagnostic.
export const legacyOrigins = `
  SELECT id article_id,initial,CASE WHEN initial THEN 0 ELSE
    coalesce((SELECT min(seq) FROM changes WHERE article_id=legacy.id),0) END fresh_seq
  FROM (
    SELECT a.id,(a.first_seen=min(a.first_seen) OVER (PARTITION BY a.feed_id)
      OR a.first_seen IS min(a.first_seen) FILTER(WHERE a.first_seen>f.gap_since) OVER (PARTITION BY a.feed_id)) initial
    FROM articles a JOIN feeds f ON f.id=a.feed_id
  ) legacy`;

export function installArrivals(db: DatabaseSync) {
  if (
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name='article_origins'").get()
  )
    return;
  db.exec(`
    CREATE TABLE article_origins(
      article_id TEXT PRIMARY KEY REFERENCES articles(id), initial INTEGER NOT NULL, fresh_seq INTEGER NOT NULL
    );
    CREATE TABLE pending_snapshots(
      feed_id TEXT PRIMARY KEY REFERENCES feeds(id), peer TEXT, ready INTEGER NOT NULL
    );
    INSERT INTO article_origins ${legacyOrigins};
    INSERT INTO pending_snapshots
      SELECT id,NULL,0 FROM feeds WHERE active=1 AND (last_success IS NULL OR gap_since=last_success);
  `);
}

// Only used transiently, never persisted or transmitted. Ignore presentation
// changes, image descriptions and ordinary whitespace for scheduling only.
// The canonical edition and all permission checks still use the full source.
export function prose(body: string) {
  const data = JSON.parse(body);
  const parts: string[] = Array.isArray(data) ? data : data.paragraphs;
  const text = data.document?.nodes
    ? originalText(data.document.nodes, false)
    : parts.join(" ");
  return text.replace(/\s+/gu, " ").trim();
}
export function changedText(
  before: string | null | undefined,
  after: string | null | undefined,
) {
  if (!before || !after || before === after) return false;
  const first = prose(before),
    second = prose(after);
  return !!first && !!second && first !== second;
}

// Resolve the same identities as the catalogue. A repeated GUID can have
// several URL aliases. Apply its last edition once per grant, preserving
// every unambiguous alias. A shared URL without a GUID is not an identity.
export function finalEntries(entries: Entry[]) {
  const counts = new Map<string, Set<string>>();
  for (const e of entries)
    if (e.url) {
      const keys = counts.get(e.url) ?? new Set<string>();
      keys.add(e.sourceId ?? e.fingerprint);
      counts.set(e.url, keys);
    }
  const last = new Map<string, { entry: Entry; aliases: Set<string> }>();
  for (const entry of entries) {
    const { sourceId, url, content: c } = entry;
    const permalink =
      url && counts.get(url)!.size === 1 ? "url:" + url : undefined;
    const identity = sourceId
      ? "id:" + sourceId
      : (permalink ?? "hash:" + entry.fingerprint);
    const key = JSON.stringify([
      identity,
      entry.permissionSource,
      c.license,
      c.permissions,
      c.useLimits,
      c.subscriberOnly,
      c.pagePolicy,
    ]);
    const aliases = last.get(key)?.aliases ?? new Set([identity]);
    if (permalink) aliases.add(permalink);
    last.delete(key);
    last.set(key, { entry, aliases });
  }
  return last.values();
}

export function weakIdentity(title: string, text: string) {
  return digest(JSON.stringify([title.replace(/\s+/gu, " ").trim(), text]));
}

export class Arrivals {
  private readonly record;
  private readonly read;
  private readonly waiting;
  private readonly pending;
  private readonly start;
  private readonly finish;
  private readonly finishTransfer;
  private readonly anonymous;
  private readonly retire;
  constructor(db: DatabaseSync) {
    this.record = db.prepare(`INSERT INTO article_origins VALUES(?,?,?)
      ON CONFLICT(article_id) DO UPDATE SET fresh_seq=excluded.fresh_seq`);
    this.read = db.prepare(
      "SELECT initial,fresh_seq FROM article_origins WHERE article_id=?",
    );
    this.waiting = db.prepare(`SELECT o.fresh_seq FROM article_origins o
      JOIN essence_jobs j USING(article_id) WHERE o.article_id=? AND j.preview IS NULL
      AND (j.reason IS NULL OR (j.due<${stopped} AND j.attempts<${attemptLimit})
        OR (j.reason='ineligible' AND EXISTS (SELECT 1 FROM articles WHERE id=o.article_id AND body_bytes=0)))
      AND NOT EXISTS (SELECT 1 FROM ai_cache c WHERE c.article_id=o.article_id AND json_extract(c.result,'$.depth')='essence')`);
    this.pending = db.prepare(
      "SELECT peer,ready FROM pending_snapshots WHERE feed_id=?",
    );
    this.start = db.prepare(
      "INSERT OR REPLACE INTO pending_snapshots VALUES(?,?,?)",
    );
    this.finish = db.prepare("DELETE FROM pending_snapshots WHERE feed_id=?");
    this.finishTransfer = db.prepare(
      "DELETE FROM pending_snapshots WHERE peer=? AND ready=1",
    );
    this.retire = db.prepare(
      "UPDATE article_origins SET fresh_seq=0 WHERE fresh_seq>0 AND article_id IN (SELECT id FROM articles WHERE feed_id=?)",
    );
    this.anonymous =
      db.prepare(`SELECT body,json_extract(metadata,'$.title') title FROM articles
        WHERE feed_id=? AND body_bytes>0 AND json_extract(metadata,'$.sourceId') IS NULL`);
  }

  anonymousText(feed: string) {
    const keys = new Set<string>();
    for (const row of this.anonymous.iterate(feed)) {
      const text = prose(String(row.body));
      keys.add(weakIdentity(String(row.title), text));
      // Without even a usable URL the headline is itself mutable.
      keys.add(weakIdentity("", text));
    }
    return keys;
  }
  origin(id: string): Origin {
    const r = this.read.get(id);
    return { initial: !r || !!r.initial, fresh: !!r?.fresh_seq };
  }
  // Preserve an outstanding delivery's original cutoff through an edit
  // or first page recovery. Metadata alone cannot restart completed work.
  carry(id: string, enriched = false) {
    return Number(
      (enriched ? this.read : this.waiting).get(id)?.fresh_seq ?? 0,
    );
  }
  observe(id: string, initial: boolean, seq: number | bigint) {
    this.record.run(id, Number(initial), seq);
  }
  changingPolicy(id: string) {
    this.observe(id, false, this.carry(id));
  }
  expectSnapshot(feed: string) {
    // Do not resume abandoned work from a previous subscription period.
    // Accepted readings, origin cohorts and usage records are independent.
    this.retire.run(feed);
    this.start.run(feed, null, 0);
  }
  pendingPoll(feed: string) {
    return !!this.pending.get(feed);
  }
  complete(feed: string) {
    this.finish.run(feed);
  }
  // Feed metadata and article pages travel separately. A first poll that
  // wins the race against an interrupted transfer is itself a snapshot.
  peerFeed(feed: string, peer: string, activating: boolean, ready: boolean) {
    if (activating) this.retire.run(feed);
    if (activating || this.pending.get(feed)?.peer === peer)
      this.start.run(feed, peer, Number(ready));
  }
  peerComplete(peer: string) {
    this.finishTransfer.run(peer);
  }
}
