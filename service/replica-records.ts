import { changedText, type Origin } from "./arrivals.ts";
import { originalTags, type OriginalNode } from "../shared/original.ts";
import { displayableSummary, readableEdition } from "../shared/edition.ts";
import {
  betaEngine,
  qwenEngine,
  qwenEssenceEngine,
  summaryDepths,
  type StageSummary,
} from "../shared/summary.ts";
import {
  fieldKey,
  mergeReading,
  readingStages,
  type ReadingEdit,
} from "../shared/reading-sync.ts";
import { publicUrl } from "./network.ts";
import { readablePng } from "./png.ts";
import { Journal, type Topic } from "./replica-log.ts";
import { digest, FeedError, type FeedContent } from "./types.ts";
import { summaryCacheKey } from "./summaries.ts";
import type { Catalog } from "./catalog.ts";

export function requirePeer(ok: unknown): asserts ok {
  if (!ok)
    throw new FeedError(
      "sync_conflict",
      "Library data did not match. Local edits are safe. Check both installations.",
      409,
    );
}
export const uuid = (s: string) =>
  typeof s === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(s);
const hash = (s: string) => typeof s === "string" && /^[\da-f]{64}$/.test(s);
interface FeedRecord {
  snapshotComplete?: boolean;
  kind: "feed";
  id: string;
  url: string;
  title: string;
  active: boolean;
  source: string;
  aliases: string[];
  withdrawals: string[];
  outlines: { folders: string[]; title: string; html: string | null }[];
  blocked: boolean;
  policy: string | null;
  until: number;
}
interface Metadata extends Omit<FeedContent, "document" | "paragraphs"> {
  id: string;
  feedId: string;
  revision: string;
  sourceId: string | null;
  withdrawn: boolean;
  title: string;
  url: string | null;
  discussion: string | null;
  author: string | null;
  published: string | null;
  received: string;
  pageUrl?: string;
  outcome?: string;
  inferenceOrigin?: string;
}
interface Edition {
  meta: Metadata;
  body: string | null;
}
interface ArticleRecord {
  origin?: Origin;
  kind: "article";
  id: string;
  feed: string;
  aliases: string[];
  edition: Edition;
  page?: Edition & { checked: number };
}
interface Extras {
  kind: "extra";
  id: string;
  fingerprint: string;
  revision: string;
  states: ReadingEdit[];
  readings: StageSummary[];
}
export type RecordData = FeedRecord | ArticleRecord | Extras;
export type Item = { seq: number; base: string | null; data: RecordData };
type LocalArticle = Metadata & { paragraphs: string[]; document?: unknown };
function fingerprint(a: LocalArticle) {
  return digest(
    JSON.stringify([
      a.title,
      a.author,
      a.url,
      a.paragraphs,
      a.document,
      a.provenance,
      a.license,
      a.coverage,
      a.subscriberOnly,
      a.permissions,
      a.useLimits,
    ]),
  );
}
function mayRead(a: LocalArticle) {
  return (
    readableEdition(a) &&
    a.permissions.copy &&
    !a.useLimits?.copy &&
    a.permissions.summarise &&
    !a.useLimits?.localAI &&
    a.paragraphs.length > 0
  );
}
function cacheable(s: StageSummary, a: LocalArticle, revision: string) {
  return (
    mayRead(a) &&
    summaryDepths.includes(s.depth) &&
    (s.engine === betaEngine ||
      s.engine === qwenEngine ||
      (s.depth === "essence" && s.engine === qwenEssenceEngine)) &&
    displayableSummary(s, revision, a.coverage, s.depth, a.paragraphs.length)
  );
}

// The same owner may retain a local reading copy on another paired installation.
// Explicit copy, storage and access restrictions take precedence over convenience.
function transferable(meta: Metadata) {
  return (
    readableEdition(meta) && meta.permissions.copy && !meta.useLimits?.copy
  );
}
function redact(meta: Metadata): Edition {
  const data = {
    ...meta,
    revision: digest(meta.revision + "/metadata-only"),
    reason: "Text cannot be transferred to this device.",
    permissions: {
      display: false,
      copy: false,
      retain: false,
      export: false,
      summarise: false,
    },
  };
  delete data.pageCandidate;
  return { meta: data, body: "[]" };
}
const strings = (rows: Record<string, unknown>[]) =>
  rows.map((r) => String(r.x));
function edition(row: Record<string, unknown>): Edition {
  return {
    meta: JSON.parse(String(row.metadata)),
    body: row.body === null ? null : String(row.body),
  };
}
function validateNodes(nodes: OriginalNode[], level = 0) {
  requirePeer(Array.isArray(nodes) && level < 100);
  for (const node of nodes) {
    if (typeof node === "string") continue;
    requirePeer(originalTags.includes(node.tag));
    if (node.href !== undefined) publicUrl(node.href);
    if (node.image !== undefined) {
      requirePeer(
        node.tag === "img" &&
          node.image.startsWith("data:image/png;base64,") &&
          readablePng(Buffer.from(node.image.slice(22), "base64")),
      );
    }
    validateNodes(node.children, level + 1);
  }
}
function validateEdition(e: Edition) {
  const m = e.meta;
  requirePeer(
    hash(m.revision) &&
      typeof m.title === "string" &&
      typeof m.withdrawn === "boolean" &&
      ["missing", "complete", "unverified", "excerpt"].includes(m.coverage) &&
      typeof m.permissions.retain === "boolean" &&
      typeof m.permissions.display === "boolean",
  );
  for (const url of [
    m.url,
    m.discussion,
    m.pageCandidate?.url,
    m.pageUrl,
    m.inferenceOrigin,
  ])
    if (url) publicUrl(url);
  if (e.body) {
    const body = JSON.parse(e.body);
    const paragraphs = Array.isArray(body) ? body : body.paragraphs;
    requirePeer(
      Array.isArray(paragraphs) &&
        paragraphs.every((p) => typeof p === "string"),
    );
    if (body.document) validateNodes(body.document.nodes);
    if (paragraphs.length || body.document) requirePeer(transferable(m));
  }
}
function restrictive(m: Metadata) {
  return (
    m.withdrawn ||
    m.subscriberOnly ||
    m.outcome === "restriction" ||
    m.outcome === "access" ||
    !!m.pagePolicy ||
    !!m.useLimits?.copy ||
    !!m.useLimits?.localAI ||
    (!m.permissions.retain && !m.pageCandidate) ||
    (m.permissions.retain && (!m.permissions.summarise || !m.permissions.copy))
  );
}
function losesRights(old: Metadata, next: Metadata) {
  return (
    (old.permissions.display && !next.permissions.display) ||
    (old.permissions.retain && !next.permissions.retain) ||
    (old.permissions.copy && !next.permissions.copy) ||
    (old.permissions.summarise && !next.permissions.summarise) ||
    (!!old.permissions.export && !next.permissions.export) ||
    (!old.subscriberOnly && next.subscriberOnly) ||
    next.withdrawn
  );
}

export class Records extends Journal {
  readonly terms: ReadonlyMap<string, string>;
  private readonly now: () => number;
  constructor(
    catalog: Catalog,
    config: ConstructorParameters<typeof Journal>[1],
    terms: ReadonlyMap<string, string> = new Map(),
    now: () => number = Date.now,
  ) {
    super(catalog, config);
    this.terms = terms;
    this.now = now;
  }
  pack(topic: Topic, id: string): RecordData {
    const db = this.db;
    if (topic === "feed") {
      const f = this.catalog.get(this.owner, id);
      const use = db
        .prepare("SELECT blocked,page_policy FROM feed_use WHERE feed_id=?")
        .get(id);
      return {
        kind: "feed",
        snapshotComplete: !this.catalog.arrivals.pendingPoll(id),
        id: this.remote("feed", id).id,
        active: !!f.active,
        title: f.title,
        url: publicUrl(f.url).href,
        until: f.not_before,
        source: String(
          db
            .prepare("SELECT source_ref FROM portable_sources WHERE feed_id=?")
            .get(id)!.source_ref,
        ),
        aliases: strings(
          db.prepare("SELECT url x FROM feed_aliases WHERE feed_id=?").all(id),
        ).map((s) => publicUrl(s).href),
        withdrawals: strings(
          db
            .prepare("SELECT source_id x FROM withdrawn_ids WHERE feed_id=?")
            .all(id),
        ),
        outlines: db
          .prepare(
            "SELECT folders,title,html_url FROM subscription_outlines WHERE feed_id=?",
          )
          .all(id)
          .map((row) => ({
            folders: JSON.parse(String(row.folders)),
            title: String(row.title),
            html: row.html_url ? publicUrl(String(row.html_url)).href : null,
          })),
        blocked: !!use?.blocked,
        policy: use?.page_policy ? String(use.page_policy) : null,
      };
    }
    const a: LocalArticle = this.catalog.article(this.owner, id);
    const remote = this.remote("article", id).id;
    if (topic === "extra") {
      const states = db
        .prepare(
          "SELECT payload FROM reading_fields WHERE owner=? AND article_id=?",
        )
        .all(this.owner, id)
        .map((r) => JSON.parse(String(r.payload)));
      const readings = db
        .prepare(
          "SELECT result FROM ai_cache WHERE article_id=? AND revision=?",
        )
        .all(id, a.revision)
        .map((r) => JSON.parse(String(r.result)) as StageSummary)
        .filter((s) => cacheable(s, a, a.revision));
      return {
        kind: "extra",
        id: remote,
        revision: a.revision,
        fingerprint: fingerprint(a),
        states,
        readings,
      };
    }
    const base = edition(
      db.prepare("SELECT metadata,body FROM articles WHERE id=?").get(id)!,
    );
    const page = db
      .prepare(
        "SELECT metadata,body,checked FROM page_editions WHERE article_id=?",
      )
      .get(id);
    const out: ArticleRecord = {
      kind: "article",
      origin: this.catalog.arrivals.origin(id),
      id: remote,
      feed: this.remote("feed", a.feedId).id,
      aliases: strings(
        db
          .prepare(
            "SELECT alias x FROM item_aliases WHERE article_id=? ORDER BY rowid",
          )
          .all(id),
      ),
      edition: base,
    };
    if (!transferable(base.meta) && base.body !== "[]")
      out.edition = redact(base.meta);
    if (page) {
      const p = edition(page);
      if (transferable(p.meta))
        out.page = { ...p, checked: Number(page.checked) };
      else out.edition = redact(p.meta);
    }
    return out;
  }

  private feed(data: FeedRecord, base: string | null, client?: string) {
    const db = this.db,
      owner = this.owner;
    requirePeer(
      typeof data.title === "string" &&
        typeof data.active === "boolean" &&
        hash(data.source) &&
        Number.isSafeInteger(data.until),
    );
    const aliases = new Set(
      [data.url, ...data.aliases].map((s) => publicUrl(s).href),
    );
    const matches = new Set<string>();
    for (const url of aliases) {
      const prior = this.catalog.find(owner, url);
      if (prior) matches.add(prior.id);
    }
    const local = this.local("feed", data.id);
    if (db.prepare("SELECT 1 FROM feeds WHERE id=?").get(local)) {
      this.catalog.get(owner, local);
      matches.add(local);
    }
    requirePeer(matches.size <= 1);
    const id = [...matches][0] ?? local;
    const existing = matches.size ? this.catalog.get(owner, id) : undefined;
    // A disconnected stale activation may never undo a deliberate unsubscribe.
    const active =
      this.laptop ||
      !existing ||
      !data.active ||
      existing.active ||
      base === "off"
        ? Number(data.active)
        : 0;
    if (active && !existing?.active)
      requirePeer(
        Number(
          db
            .prepare("SELECT count(*) n FROM feeds WHERE owner=? AND active=1")
            .get(owner)!.n,
        ) < 256,
      );
    if (!existing) {
      db.prepare(
        "INSERT INTO feeds(id,owner,url,title,active,validator_url,next_poll,not_before) VALUES(?,?,?,?,?,?,?,?)",
      ).run(
        id,
        owner,
        data.url,
        data.title,
        active,
        data.url,
        this.now() + 1800000,
        data.until,
      );
      db.prepare("INSERT INTO portable_sources VALUES(?,?)").run(
        id,
        data.source,
      );
    } else {
      db.prepare(
        `UPDATE feeds SET active=?,title=?,url=?,not_before=max(not_before,?),lease=CASE WHEN ?=0 THEN NULL ELSE lease END WHERE id=?`,
      ).run(
        active,
        this.laptop ? data.title : existing.title,
        this.laptop ? data.url : existing.url,
        data.until,
        active,
        id,
      );
    }
    if (active)
      this.catalog.arrivals.peerFeed(
        id,
        client ?? "home",
        !existing?.active,
        data.snapshotComplete === true,
      );
    for (const url of aliases)
      db.prepare("INSERT OR IGNORE INTO feed_aliases VALUES(?,?,?)").run(
        owner,
        url,
        id,
      );
    for (const o of data.outlines) {
      requirePeer(
        Array.isArray(o.folders) &&
          o.folders.every((f) => typeof f === "string") &&
          typeof o.title === "string",
      );
      if (o.html) publicUrl(o.html);
      db.prepare(
        "INSERT OR IGNORE INTO subscription_outlines VALUES(?,?,?,?)",
      ).run(id, JSON.stringify(o.folders), o.title, o.html);
    }
    for (const ref of data.withdrawals) {
      requirePeer(typeof ref === "string");
      db.prepare("INSERT OR IGNORE INTO withdrawn_ids VALUES(?,?)").run(
        id,
        ref,
      );
      this.catalog.withdrawPeer(id, ref);
    }
    if (this.laptop || !existing || data.blocked || data.policy)
      db.prepare("INSERT OR REPLACE INTO feed_use VALUES(?,?,?)").run(
        id,
        Number(data.blocked),
        data.policy,
      );
    if (this.laptop)
      this.linkId("feed", id, data.id, data.active ? "on" : "off");
    return id;
  }
  private article(
    data: ArticleRecord,
    base: string | null,
    seq: number,
    client?: string,
  ) {
    requirePeer(base === null || hash(base));
    const db = this.db;
    const feedId = this.local("feed", data.feed);
    const feed = this.catalog.get(this.owner, feedId);
    const local = this.local("article", data.id);
    const candidates = new Set<string>();
    if (db.prepare("SELECT 1 FROM articles WHERE id=?").get(local))
      candidates.add(local);
    for (const alias of data.aliases) {
      requirePeer(typeof alias === "string" && /^(id|url|hash):/.test(alias));
      if (alias.startsWith("url:")) publicUrl(alias.slice(4));
      const row = db
        .prepare(
          "SELECT article_id FROM item_aliases WHERE feed_id=? AND alias=?",
        )
        .get(feedId, alias);
      if (row) candidates.add(String(row.article_id));
    }
    requirePeer(candidates.size <= 1 && data.aliases.length > 0);
    const id = [...candidates][0] ?? local;
    const old: LocalArticle | undefined = candidates.size
      ? this.catalog.article(this.owner, id)
      : undefined;
    if (old)
      requirePeer(
        old.feedId === feedId &&
          (old.id === local ||
            !old.sourceId ||
            !data.edition.meta.sourceId ||
            old.sourceId === data.edition.meta.sourceId),
      );
    validateEdition(data.edition);
    if (data.page) validateEdition(data.page);
    const incoming = data.page?.meta ?? data.edition.meta;
    const withdrawn =
      incoming.sourceId &&
      db
        .prepare("SELECT 1 FROM withdrawn_ids WHERE feed_id=? AND source_id=?")
        .get(feedId, incoming.sourceId);
    const feedUse = db
      .prepare("SELECT blocked,page_policy FROM feed_use WHERE feed_id=?")
      .get(feedId);
    const terms = [feed.url, incoming.url, incoming.pageUrl].map(
      (u) => u && this.terms.get(publicUrl(u).origin),
    );
    if (
      terms.includes("no-retention") ||
      (!!feedUse?.blocked && incoming.permissions.retain) ||
      ((terms.includes("feed-only") || !!feedUse?.page_policy) && data.page)
    ) {
      data.edition = redact(incoming);
      delete data.page;
    }
    if (terms.includes("feed-only") || feedUse?.page_policy) {
      delete data.edition.meta.pageCandidate;
      data.edition.meta.pagePolicy = "Page retrieval restricted.";
    }
    const meta = data.page?.meta ?? data.edition.meta;
    if (this.laptop) this.linkId("article", id, data.id, incoming.revision);
    if (old?.withdrawn) return id;
    if (withdrawn && !meta.withdrawn) {
      if (old) {
        this.catalog.withdrawPeer(feedId, incoming.sourceId!);
        return id;
      }
      data.edition = redact(meta);
      data.edition.meta.withdrawn = true;
      data.edition.meta.coverage = "missing";
      delete data.page;
    }
    const next = data.page?.meta ?? data.edition.meta;
    if (
      old &&
      !this.laptop &&
      !next.withdrawn &&
      restrictive(old) &&
      losesRights(next, old)
    )
      return id;
    if (old && !this.laptop && !losesRights(old, next)) {
      // A lost response can leave several successive uploads based on the
      // same older edition. Only the client that installed the current change
      // may continue that chain. A home edit, even a revert, breaks it.
      if (restrictive(old)) return id;
      if (old.revision !== base) {
        const continuation = db
          .prepare(
            `SELECT 1 FROM replica_article_origin
             WHERE article_id=? AND client=? AND upload_seq<? AND base IS ?
               AND change_seq=(SELECT max(seq) FROM changes WHERE article_id=?)`,
          )
          .get(id, client ?? null, seq, base, id);
        if (!continuation) return id;
      }
    }
    if (old && old.revision === next.revision) return id;
    const firstSeen = Date.parse(old?.received ?? next.received);
    requirePeer(Number.isFinite(firstSeen));
    for (const e of [data.edition, data.page])
      if (e) {
        e.meta.id = id;
        e.meta.feedId = feedId;
        e.meta.received = new Date(firstSeen).toISOString();
      }
    const prior = db
      .prepare(
        "SELECT a.body,p.body page FROM articles a LEFT JOIN page_editions p ON a.id=p.article_id WHERE a.id=?",
      )
      .get(id);
    const origin = data.origin;
    requirePeer(
      !origin ||
        (typeof origin.initial === "boolean" &&
          typeof origin.fresh === "boolean"),
    );
    // A collector on an older version has no provenance. Unseen entries
    // from that peer stay historical, but genuine edits can still qualify.
    const fresh = prior
      ? origin?.fresh !== false &&
        (changedText(String(prior.body), data.edition.body) ||
          changedText(prior.page as string | null, data.page?.body))
      : origin?.fresh === true;
    const carry =
      prior && !fresh
        ? this.catalog.arrivals.carry(id, !!data.page?.body && !prior.page)
        : 0;
    // Replacing the syndicated row must fence a concurrent manual poll on
    // either machine. Its older response cannot undo an imported restriction.
    if (prior)
      db.prepare(
        "UPDATE feeds SET etag=NULL,modified=NULL,lease=NULL WHERE id=?",
      ).run(feedId);
    const body = data.edition.body ?? "[]";
    const size = body === "[]" ? 0 : Buffer.byteLength(body);
    const totals = db
      .prepare(
        `SELECT coalesce(sum(body_bytes),0) b,coalesce(sum(length(cast(p.body AS BLOB))),0) p FROM articles a JOIN feeds f ON f.id=a.feed_id LEFT JOIN page_editions p ON p.article_id=a.id WHERE f.owner=? AND a.id!=?`,
      )
      .get(this.owner, id)!;
    requirePeer(
      Number(totals.b) + size <= 64 * 1024 * 1024 &&
        Number(totals.p) + Buffer.byteLength(data.page?.body ?? "") <=
          16 * 1024 * 1024,
    );
    const m = data.edition.meta;
    db.prepare(
      `INSERT INTO articles VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      revision=excluded.revision,metadata=excluded.metadata,body=excluded.body,body_bytes=excluded.body_bytes`,
    ).run(id, feedId, firstSeen, m.revision, JSON.stringify(m), body, size);
    if (data.page)
      db.prepare("INSERT INTO page_editions VALUES(?,?,?,?)").run(
        id,
        JSON.stringify(data.page.meta),
        data.page.body,
        data.page.checked,
      );
    for (const alias of data.aliases)
      db.prepare("INSERT OR IGNORE INTO item_aliases VALUES(?,?,?)").run(
        feedId,
        alias,
        id,
      );
    if (next.withdrawn && next.sourceId)
      db.prepare("INSERT OR IGNORE INTO withdrawn_ids VALUES(?,?)").run(
        feedId,
        next.sourceId,
      );
    const change = db
      .prepare(
        "INSERT INTO changes(feed_id,article_id,sort_at,kind,metadata) VALUES(?,?,?,?,?)",
      )
      .run(
        feedId,
        id,
        Date.parse(next.published ?? next.received) || firstSeen,
        next.withdrawn ? "withdrawal" : "upsert",
        JSON.stringify(next),
      );
    this.catalog.arrivals.observe(
      id,
      origin?.initial ?? true,
      fresh ? change.lastInsertRowid : carry,
    );
    if (this.laptop) {
      // Seeding or rescanning the laptop must never backfill old articles.
      db.prepare(
        "UPDATE essence_jobs SET change_seq=0,lease=NULL WHERE article_id=?",
      ).run(id);
    } else {
      // Write origin only when this upload actually installed an edition.
      // The idempotency receipt also covers conflicts, so it cannot prove this.
      requirePeer(client);
      db.prepare(
        "INSERT OR REPLACE INTO replica_article_origin VALUES(?,?,?,?,?)",
      ).run(id, client, seq, base, change.lastInsertRowid);
      // Only new or revised editions reach here. Keep the home queue's normal
      // activation cutoff. Allow the following cache pages to arrive before
      // the worker checks for a saved Essence, even across a short reconnect.
      db.prepare(
        "UPDATE essence_jobs SET due=max(due,?) WHERE article_id=?",
      ).run(this.now() + 120000, id);
    }
    if (!this.laptop && !data.page && !next.withdrawn) {
      this.catalog.trackArticle(
        this.owner,
        id,
        m.revision,
        m,
        Date.parse(m.published ?? m.received),
        this.now(),
      );
    } else {
      db.prepare(
        "UPDATE recovery SET status='restricted',lease=NULL WHERE article_id=?",
      ).run(id);
    }
    if (
      old &&
      fingerprint(old) === fingerprint(this.catalog.article(this.owner, id))
    ) {
      // Two collectors may have assigned different IDs before reconciliation.
      // Keep the exact edition's offsets when the home revision wins.
      const positions = db
        .prepare(
          "SELECT field,payload FROM reading_fields WHERE owner=? AND article_id=? AND field IN ('essence','brief','understanding','original')",
        )
        .all(this.owner, id);
      for (const pos of positions) {
        const mark = JSON.parse(String(pos.payload));
        if (mark.revision === old.revision)
          db.prepare(
            "INSERT OR REPLACE INTO reading_fields(owner,article_id,field,payload) VALUES(?,?,?,?)",
          ).run(
            this.owner,
            id,
            pos.field,
            JSON.stringify({ ...mark, revision: next.revision }),
          );
      }
    }
    return id;
  }
  private extras(data: Extras) {
    const id = this.local("article", data.id);
    const a: LocalArticle = this.catalog.article(this.owner, id);
    const matches = data.fingerprint === fingerprint(a);
    requirePeer(data.states.length <= 7 && data.readings.length <= 12);
    for (const edit of data.states) {
      requirePeer(
        uuid(edit.op) &&
          Number.isSafeInteger(edit.clock) &&
          edit.clock >= 0 &&
          edit.clock <= 1e9 &&
          Number.isSafeInteger(edit.at) &&
          edit.at >= 0,
      );
      if (edit.field === "position") {
        requirePeer(
          readingStages.includes(edit.stage) &&
            Number.isFinite(edit.top) &&
            edit.top >= 0 &&
            edit.top <= 1e9 &&
            hash(edit.revision) &&
            (edit.fraction === undefined ||
              (edit.fraction >= 0 && edit.fraction <= 1)),
        );
        if (matches && edit.revision === data.revision)
          edit.revision = a.revision;
      } else if (edit.field === "progress") {
        requirePeer(
          typeof edit.opened === "boolean" &&
            typeof edit.publisherOpened === "boolean" &&
            [edit.lastStage, edit.deepest].every(
              (s) => s === undefined || readingStages.includes(s),
            ),
        );
      } else
        requirePeer(
          (edit.field === "archived" || edit.field === "saved") &&
            typeof edit.value === "boolean",
        );
      const key = fieldKey(edit);
      const old = this.db
        .prepare(
          "SELECT payload FROM reading_fields WHERE owner=? AND article_id=? AND field=?",
        )
        .get(this.owner, id, key);
      const before = old && JSON.parse(String(old.payload));
      const merged = mergeReading(before, edit);
      if (merged !== before)
        this.db
          .prepare(
            "INSERT OR REPLACE INTO reading_fields(owner,article_id,field,payload) VALUES(?,?,?,?)",
          )
          .run(this.owner, id, key, JSON.stringify(merged));
    }
    if (matches)
      for (const s of data.readings) {
        if (!cacheable(s, a, data.revision)) continue;
        const key = summaryCacheKey(
          this.owner,
          id,
          a.revision,
          a,
          s.depth,
          s.engine,
        );
        const json = JSON.stringify({ ...s, revision: a.revision });
        const old = this.db
          .prepare("SELECT result FROM ai_cache WHERE key=?")
          .get(key);
        // A retired source extract can share the generated reading's key.
        // It cannot win a conflict or count as an alternate on either host.
        if (
          old &&
          old.result !== json &&
          cacheable(JSON.parse(String(old.result)), a, a.revision)
        ) {
          // Keep a distinct accepted offline result locally. The home copy
          // wins for display, and a later source change invalidates both.
          this.db
            .prepare("INSERT OR IGNORE INTO replica_choices VALUES(?,?,?,?,?)")
            .run(
              id,
              a.revision,
              s.engine,
              s.depth,
              this.laptop ? String(old.result) : json,
            );
          if (!this.laptop) continue;
        }
        this.db
          .prepare("INSERT OR REPLACE INTO ai_cache VALUES(?,?,?,?)")
          .run(key, id, a.revision, json);
        if (this.laptop && s.depth === "essence")
          this.db
            .prepare("UPDATE essence_jobs SET preview=NULL WHERE article_id=?")
            .run(id);
      }
    return id;
  }
  apply(item: Item, client?: string) {
    const d = item.data;
    requirePeer(uuid(d.id) && Number.isSafeInteger(item.seq) && item.seq > 0);
    if (d.kind === "feed") return this.feed(d, item.base, client);
    if (d.kind === "article")
      return this.article(d, item.base, item.seq, client);
    requirePeer(d.kind === "extra");
    return this.extras(d);
  }
}
