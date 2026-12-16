import type { DatabaseSync } from "node:sqlite";
import { tableExists } from "./preparation-store.ts";
import type { Journal } from "./replica-log.ts";

// Both the read-only report and the catalogue use this projection. PR18's
// gap can move past a reactivation on a late poll or predate several
// reactivations. Peer updates could also toggle active without a local gap.
// No timestamp, batch size or publisher date can recover those boundaries.
export function originUpgrade(db: DatabaseSync) {
  const existing = tableExists(db, "article_origins");
  // The table remains after its last check is consumed. Its creation is
  // atomic with the repair, so later explicit arrivals never pass through
  // this fallback a second time.
  if (existing && tableExists(db, "legacy_snapshots")) return;

  const peerHistory = tableExists(db, "replica_receipts")
    ? `
    OR f.id IN (SELECT remote FROM replica_receipts WHERE resource LIKE 'feed/%')
    OR f.id IN (SELECT local FROM replica_ids WHERE kind='feed')`
    : "";
  const uncertain = `f.gap_since IS NOT NULL OR f.last_success IS NULL ${peerHistory}`;
  const firstChange = "(SELECT min(seq) FROM changes WHERE article_id=a.id)";
  if (!existing)
    return `
      SELECT article_id,initial,CASE WHEN initial THEN 0 ELSE coalesce(first_seq,0) END fresh_seq
      FROM (
        SELECT a.id article_id, ${firstChange} first_seq,
          (${uncertain} OR a.first_seen=min(a.first_seen) OVER (PARTITION BY a.feed_id)) initial
        FROM articles a JOIN feeds f ON f.id=a.feed_id
      )`;

  // An early M10 upgrade may already have inferred a first delivery from
  // that same incomplete history. A later qualifying sequence is positive
  // evidence of a real revision. Keep it, and never infer work from zero.
  return `
    SELECT article_id,initial OR inferred AS initial,CASE WHEN inferred THEN 0 ELSE fresh_seq END fresh_seq
    FROM (
      SELECT o.*, (o.initial=0 AND o.fresh_seq>0 AND o.fresh_seq IS ${firstChange} AND (${uncertain})) inferred
      FROM article_origins o JOIN articles a ON a.id=o.article_id JOIN feeds f ON f.id=a.feed_id
    )`;
}

// A PR18 reactivation cleared both validators and reset next_poll, but
// could leave an older gap intact. Keep a pending first poll on cooldown,
// interruption, or a schedule inconsistent with a successful PR18 poll
// (30 minutes plus up to 90 seconds of jitter, or the publisher delay).
const interrupted = `(gap_since IS NOT NULL AND etag IS NULL AND modified IS NULL AND (
  lease IS NOT NULL OR next_poll=not_before
  OR next_poll-last_success NOT BETWEEN max(ttl,freshness,${30 * 60000})
    AND max(ttl,freshness,${30 * 60000 + 90000})
))`;
const legacyPending = `(last_success IS NULL OR gap_since IS last_success OR ${interrupted})`;
const peerOnly = `(last_attempt IS NULL AND last_success IS NULL AND lease IS NULL AND next_poll<>not_before)`;

export function installArrivals(db: DatabaseSync) {
  const origins = originUpgrade(db);
  if (!origins) return;
  const existing = tableExists(db, "article_origins");
  db.exec(`
    CREATE TABLE IF NOT EXISTS article_origins(
      article_id TEXT PRIMARY KEY REFERENCES articles(id), initial INTEGER NOT NULL, fresh_seq INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pending_snapshots(
      feed_id TEXT PRIMARY KEY REFERENCES feeds(id), peer TEXT, ready INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO pending_snapshots
      SELECT id,NULL,0 FROM feeds WHERE active=1 AND ${existing ? interrupted : legacyPending};
    INSERT OR REPLACE INTO article_origins ${origins};
    CREATE TABLE IF NOT EXISTS legacy_snapshots(
      feed_id TEXT PRIMARY KEY REFERENCES feeds(id), collected INTEGER NOT NULL,
      through_seq INTEGER, candidates TEXT
    );
  `);
  if (tableExists(db, "replica_ids")) reconcileLegacyFeeds(db);
}

function reconcileLegacyFeeds(db: DatabaseSync) {
  // A mapped laptop may have never polled, or its last success might
  // predate reactivation at home. A pending upload could be a local
  // reactivation. A failed poll with no validators is indistinguishable
  // from a failed reactivation. Preserve that local poll barrier.
  db.exec(`
    INSERT INTO legacy_snapshots(feed_id,collected)
      SELECT f.id,NOT ${legacyPending} FROM feeds f JOIN replica_ids i ON i.kind='feed' AND i.local=f.id
      WHERE f.active=1 AND i.base='on'
        AND (NOT ${legacyPending} OR ${peerOnly}
          OR (f.failures>0 AND (f.etag IS NOT NULL OR f.modified IS NOT NULL)))
        AND (NOT EXISTS (SELECT 1 FROM replica_log WHERE topic='feed' AND id=f.id)
          OR (${peerOnly} AND EXISTS (SELECT 1 FROM subscription_outlines WHERE feed_id=f.id)))
        AND NOT EXISTS (SELECT 1 FROM pending_snapshots WHERE feed_id=f.id AND peer IS NOT NULL);
    INSERT OR REPLACE INTO pending_snapshots SELECT feed_id,'home',0 FROM legacy_snapshots;

    -- Only a fully transferred library can have candidate deliveries
    -- before its first upgraded sync. A feed page or timestamp alone
    -- cannot prove this, including on a restart halfway through a pull.
    UPDATE legacy_snapshots SET through_seq=(
      SELECT CAST(min(value) AS INTEGER) FROM replica_meta
      WHERE name IN ('feed','deny','article','extra')
      HAVING count(*)=4 AND min(value)=max(value) AND CAST(min(value) AS INTEGER)>0
    ) WHERE EXISTS (SELECT 1 FROM replica_meta WHERE name='updated');

    -- Home cannot distinguish an uploaded activation from a folder edit.
    -- Hold its next poll until the paired laptop corroborates a previous
    -- collection, except when home itself is awaiting a local reactivation.
    INSERT OR IGNORE INTO legacy_snapshots(feed_id,collected)
      SELECT f.id,f.last_success IS NOT NULL FROM feeds f JOIN replica_receipts r ON r.remote=f.id
      JOIN replica_meta m ON m.name='peer' AND r.client=json_extract(m.value,'$.id')
      WHERE r.resource LIKE 'feed/%' AND f.active=1
        AND (NOT ${legacyPending} OR ${peerOnly})
        AND NOT EXISTS (SELECT 1 FROM pending_snapshots WHERE feed_id=f.id AND peer IS NOT NULL);
    INSERT OR REPLACE INTO pending_snapshots
      SELECT feed_id,json_extract(m.value,'$.id'),0 FROM legacy_snapshots, replica_meta m WHERE m.name='peer';
  `);
}

export type SnapshotCheck = {
  id: string;
  collected: boolean;
  through?: number;
};

// Ask only about feeds for which the old peer consumed a feed page
// before it could carry snapshotComplete. Never rewind the journal.
export function snapshotChecks(
  peer: Journal,
  phase: "offline" | "transfer",
): SnapshotCheck[] {
  const offline = phase === "offline";
  return peer.db
    .prepare(
      `
    SELECT i.remote,l.collected,l.through_seq FROM legacy_snapshots l
    JOIN feeds f ON f.id=l.feed_id JOIN replica_ids i ON i.kind='feed' AND i.local=f.id
    WHERE (l.candidates IS NOT NULL)=? AND f.owner=? AND f.active=1 AND i.base='on'
  `,
    )
    .all(Number(offline), peer.owner)
    .map((r) => ({
      id: String(r.remote),
      collected: !offline && !!r.collected,
      ...(offline && { through: Number(r.through_seq) }),
    }));
}

export function finishUpload(
  peer: Journal,
  client: string,
  checks: SnapshotCheck[] = [],
) {
  // Only this installation can confirm its own completed upload.
  // A local reactivation (no peer) still needs its first parsed poll.
  peer.catalog.transaction(() => {
    if (checks.length) {
      const prior = peer.db.prepare(
        "SELECT collected FROM legacy_snapshots l JOIN feeds f ON f.id=l.feed_id WHERE f.id=? AND f.owner=? AND f.active=1",
      );
      for (const check of checks) {
        const home = prior.get(check.id, peer.owner);
        if (home && (check.collected || home.collected))
          peer.catalog.arrivals.peerFeed(check.id, client, false, true);
      }
    }
    peer.catalog.arrivals.peerComplete(client);
  });
}

export function completedSnapshots(peer: Journal, checks: SnapshotCheck[]) {
  return peer.db
    .prepare(
      `
      SELECT f.id FROM json_each(?) c JOIN feeds f ON f.id=json_extract(c.value,'$.id')
      JOIN replica_log l ON l.topic='feed' AND l.id=f.id
      WHERE f.owner=? AND f.active=1 AND l.seq<=coalesce(json_extract(c.value,'$.through'),l.seq)
      AND NOT EXISTS (SELECT 1 FROM pending_snapshots WHERE feed_id=f.id)
    `,
    )
    .all(JSON.stringify(checks), peer.owner)
    .map((r) => String(r.id));
}

// An already synchronised laptop may collect offline before its first
// upgrade handshake. Require the same completed home feed at its last
// common cursor, before any upload can advance the home feed journal.
export function resolveOffline(
  peer: Journal,
  checks: SnapshotCheck[],
  completed: string[],
) {
  if (!checks.length) return;
  peer.catalog.transaction(() => {
    // Restore only the qualifying change, never the sequence of a
    // subsequent title or policy change. Usual edition, activation,
    // permission and withdrawal checks still decide what can run.
    const confirm = peer.db.prepare(`
        WITH candidates AS (
          SELECT c.article_id,min(c.seq) first_seq,max(c.seq) last_seq
          FROM legacy_snapshots l JOIN json_each(l.candidates) e
          JOIN changes c ON c.seq=e.value AND c.feed_id=l.feed_id
          WHERE l.feed_id=? GROUP BY c.article_id
        )
        UPDATE article_origins SET fresh_seq=max(fresh_seq,c.last_seq),
          initial=initial AND c.first_seq<>(SELECT min(seq) FROM changes WHERE article_id=c.article_id)
        FROM candidates c WHERE c.article_id=article_origins.article_id`);
    const clear = peer.db.prepare(
      "DELETE FROM legacy_snapshots WHERE feed_id=?",
    );
    for (const { id } of checks) {
      const local = peer.local("feed", id);
      if (completed.includes(id)) confirm.run(local);
      clear.run(local);
    }
  });
}
