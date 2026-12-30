import type { Catalog, Feed } from "./catalog.ts";
import { canUseNewsletter, EssenceEditions } from "./essence-edition.ts";
import type { Target } from "./newsletter.ts";
import { substackHost } from "./private-policy.ts";
import type { Poller } from "./poller.ts";
import { digest, FeedError, type Entry, type ParsedFeed } from "./types.ts";
import { publicUrl } from "./network.ts";
import { plan, latestInbox } from "./preparation-store.ts";

type Primary = {
  url: string;
  sourceId: string | null;
  title: string;
  publication: string;
  published: string | null;
  updated: string | null;
  author: string | null;
};
type Fallback = {
  target: Target;
  paragraphs: string[];
  kind: "publisher" | "description";
};
const clean = (s: string) => s.normalize("NFC").trim().replace(/\s+/g, " ");

// Only a public publisher edition of this exact article. Neither a similar
// title nor a different story in a feed on the same host establishes identity.
export function matchPublisher(p: ParsedFeed, a: Primary) {
  if (
    p.pagePolicy ||
    p.pageRestriction ||
    p.useLimits ||
    p.withdrawals.length ||
    !a.title ||
    !a.sourceId ||
    clean(p.title) !== clean(a.publication)
  )
    return;
  const matches = p.entries.filter(
    (e) => e.url === a.url || e.sourceId === a.sourceId,
  );
  if (matches.length !== 1) return;
  const e = matches[0],
    c = e.content;
  if (
    e.url !== a.url ||
    clean(e.title) !== clean(a.title) ||
    e.published !== a.published ||
    e.updated !== a.updated ||
    e.sourceId !== a.sourceId ||
    (a.author && e.author !== a.author) ||
    c.pagePolicy ||
    c.useLimits ||
    c.subscriberOnly ||
    c.license === "prohibited" ||
    c.coverage === "missing" ||
    !c.permissions.display ||
    !c.permissions.retain ||
    !c.permissions.copy ||
    !c.permissions.summarise ||
    !c.paragraphs.length ||
    Buffer.byteLength(c.paragraphs.join("\n")) > 100000
  )
    return;
  return c.paragraphs;
}

export class PublisherRecovery {
  private readonly db;
  private readonly owner: string;
  private readonly catalog: Catalog;
  private readonly poller: Poller;
  private readonly now: () => number;
  private descriptions = new Map<
    string,
    { text: string[]; revision: string; timer: ReturnType<typeof setTimeout> }
  >();
  constructor(catalog: Catalog, owner: string, poller: Poller, now = Date.now) {
    this.catalog = catalog;
    this.db = catalog.db;
    this.owner = owner;
    this.poller = poller;
    this.now = now;
    this.db.exec(`CREATE TABLE IF NOT EXISTS publisher_attempts(
      article_id TEXT PRIMARY KEY REFERENCES articles(id) ON DELETE CASCADE,
      revision TEXT NOT NULL, attempts INTEGER NOT NULL, due INTEGER NOT NULL, source TEXT
    );`);
    poller.onDescriptions((f, entries) => this.capture(f, entries));
  }

  private capture(feed: Feed, entries: Entry[]) {
    if (
      feed.owner !== this.owner ||
      !feed.active ||
      feed.paused ||
      !entries.some((e) => e.fallbackDescription)
    )
      return;
    const p = plan(this.db, this.owner);
    if (!p.enabled || !p.options.continuous || p.options.paused) return;
    const candidates = this.db
      .prepare(
        `SELECT a.id,a.metadata FROM (${latestInbox(this.db)}) i JOIN articles a ON a.id=i.article_id
      JOIN newsletter_matches m ON m.article_id=a.id AND m.revision=a.revision
      WHERE a.feed_id=? AND NOT EXISTS(SELECT 1 FROM ai_cache c WHERE c.article_id=a.id AND c.revision=a.revision AND json_extract(c.result,'$.depth')='essence')`,
      )
      .all(this.owner, feed.id);
    for (const row of candidates) {
      const a = JSON.parse(String(row.metadata)) as Primary & {
          revision: string;
        },
        id = String(row.id);
      const matches = entries.filter(
        (e) => e.url === a.url || e.sourceId === a.sourceId,
      );
      const e = matches[0];
      if (
        matches.length !== 1 ||
        !e.fallbackDescription ||
        e.url !== a.url ||
        e.sourceId !== a.sourceId ||
        e.title !== a.title ||
        !a.sourceId
      )
        continue;
      clearTimeout(this.descriptions.get(id)?.timer);
      const timer = setTimeout(() => this.descriptions.delete(id), 600000);
      timer.unref();
      this.descriptions.set(id, {
        text: e.fallbackDescription,
        revision: a.revision,
        timer,
      });
    }
  }
  clear() {
    for (const d of this.descriptions.values()) clearTimeout(d.timer);
    this.descriptions.clear();
  }

  private origin(f: Feed, a: Primary) {
    const link = publicUrl(a.url),
      primary = publicUrl(f.validator_url);
    if (
      link.protocol !== "https:" ||
      primary.protocol !== "https:" ||
      link.search ||
      link.hash ||
      primary.search ||
      substackHost(link.href) ||
      substackHost(primary.href)
    )
      return;
    // A hosted syndicator must show a consistent publisher on independent
    // deliveries before we follow even a public feed discovery link.
    if (primary.origin !== link.origin) {
      if (
        !["feeds.feedburner.com", "feeds.feedblitz.com"].includes(
          primary.hostname,
        )
      )
        return;
      const links = this.db
        .prepare(
          "SELECT DISTINCT json_extract(metadata,'$.url') url FROM articles WHERE feed_id=? LIMIT 10",
        )
        .all(f.id);
      if (
        links.length < 3 ||
        !links.every(
          (r) => r.url && publicUrl(String(r.url)).origin === link.origin,
        )
      )
        return;
    }
    return link.origin;
  }

  // Never let an earlier gap release the rest of the queue straight to
  // Gmail. A publisher route is either inapplicable or must run first.
  mailReady(t: Target) {
    const a = this.catalog.pageInput(this.owner, t.id);
    if (a.revision !== t.revision) return false;
    if (a.pagePolicy || !a.sourceId) return true;
    try {
      if (!this.origin(this.catalog.get(this.owner, a.feedId), a)) return true;
    } catch {
      return true;
    }
    return !!this.db
      .prepare(
        "SELECT 1 FROM publisher_attempts WHERE article_id=? AND revision=?",
      )
      .get(t.id, t.revision);
  }
  // One article per check. Charge the attempt before any network or model
  // request. Keep cooldowns through a restart and forget them on a new edition.
  async next(
    targets: Target[],
    valid: () => boolean,
  ): Promise<Fallback | undefined> {
    const now = this.now(),
      ed = new EssenceEditions(this.db);
    for (const t of targets) {
      if (!valid()) return;
      const row = ed.get(this.owner, t.id);
      if (
        !row?.active ||
        row.lease ||
        row.preview ||
        row.seq !== t.seq ||
        row.article.revision !== t.revision ||
        row.article.pagePolicy ||
        !canUseNewsletter(row.article) ||
        ed.saved(this.owner, row.article)
      )
        continue;
      const a = this.catalog.pageInput(this.owner, t.id),
        f = this.catalog.get(this.owner, a.feedId);
      if (
        f.paused ||
        !f.active ||
        a.withdrawn ||
        a.revision !== t.revision ||
        f.lease ||
        f.error ||
        !a.sourceId ||
        a.url !== t.url
      )
        continue;
      const prior = this.db
        .prepare(
          "SELECT attempts,due,source FROM publisher_attempts WHERE article_id=? AND revision=?",
        )
        .get(t.id, t.revision);
      const n = Number(prior?.attempts ?? 0);
      if (n >= 3 || Number(prior?.due) > now) continue;
      let origin;
      try {
        origin = this.origin(f, a);
      } catch {
        continue;
      }
      if (!origin) continue;
      this.db
        .prepare(
          `INSERT INTO publisher_attempts VALUES(?,?,?,?,?) ON CONFLICT(article_id) DO UPDATE SET revision=excluded.revision,attempts=excluded.attempts,due=excluded.due,source=excluded.source`,
        )
        .run(
          t.id,
          t.revision,
          n + 1,
          now + [3600000, 86400000, 604800000][n],
          prior?.source ?? null,
        );
      const take = (paragraphs: string[], kind: Fallback["kind"]) => {
        const signature = digest(JSON.stringify(paragraphs));
        if (
          prior?.source === signature ||
          signature === digest(JSON.stringify(row.article.paragraphs)) ||
          !valid()
        )
          return;
        this.db
          .prepare(
            "UPDATE publisher_attempts SET source=? WHERE article_id=? AND revision=?",
          )
          .run(signature, t.id, t.revision);
        return { target: t, paragraphs, kind };
      };
      // Keep feed, article, edition and cache identities immutable. Discover
      // from the publisher's head only, never an article body or a mirror.
      let address = origin + ["/feed/", "/rss.xml", "/atom.xml"][n];
      const defer = (e: unknown) => {
        if (!(e instanceof FeedError)) return false;
        if (e.retryAt)
          this.db
            .prepare(
              "UPDATE publisher_attempts SET due=max(due,?) WHERE article_id=? AND revision=?",
            )
            .run(e.retryAt, t.id, t.revision);
        return (
          !!e.retryAt ||
          [
            "robots_denied",
            "terms_denied",
            "http_429",
            "http_403",
            "http_401",
          ].includes(e.code)
        );
      };
      if (!n)
        try {
          const discovered = await this.poller.publisher(origin + "/", true);
          if (discovered?.href) address = discovered.href;
        } catch (e) {
          if (defer(e)) return;
        }
      if (!valid()) return;
      if (
        ![f.url, f.validator_url].some(
          (u) => u.replace(/\/$/, "") === address.replace(/\/$/, ""),
        ) &&
        new URL(address).origin === origin
      ) {
        try {
          const p = (await this.poller.publisher(address))?.parsed;
          const text = p && matchPublisher(p, a);
          if (text) {
            const chosen = take(text, "publisher");
            if (chosen) return chosen;
          }
        } catch (e) {
          if (defer(e)) return;
        }
      }
      if (!valid()) return;
      // A page is eligible only through the normal per-article grant. Never
      // displace stored prose or a cache while checking an alternate source.
      const current = ed.get(this.owner, t.id);
      if (
        !current ||
        current.article.revision !== t.revision ||
        ed.saved(this.owner, current.article)
      )
        return;
      if (
        a.pageCandidate &&
        a.checked === null &&
        !current.article.paragraphs.length &&
        new URL(a.pageCandidate.url).origin === origin
      ) {
        await this.poller.original(this.owner, t.id);
        return;
      }
      const saved = this.descriptions.get(t.id);
      if (saved && saved.revision === t.revision) {
        clearTimeout(saved.timer);
        this.descriptions.delete(t.id);
        return take(saved.text, "description");
      }
      return;
    }
  }
}
