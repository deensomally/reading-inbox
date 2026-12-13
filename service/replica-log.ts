import type { Catalog } from "./catalog.ts";
import { ReadingSync } from "./reading-sync.ts";
import { randomUUID } from "node:crypto";

// Journal only the identity of a changed resource, never an obsolete body.
// An invalidation racing a page read therefore cannot resurrect stored text.
export const topics = ["feed", "deny", "article", "extra"] as const;
export type Topic = (typeof topics)[number];
export type Role = "home" | "laptop";
export interface Config {
  role: Role;
  owner: string;
  host: string;
}
export function installation(catalog: Catalog) {
  const row = catalog.db
    .prepare("SELECT value FROM settings WHERE name='hybrid-installation'")
    .get();
  return row
    ? (JSON.parse(String(row.value)) as Config & { id: string })
    : undefined;
}

export function setup(catalog: Catalog, config: Config) {
  const db = catalog.db,
    existing = installation(catalog);
  if (
    existing &&
    (existing.role !== config.role ||
      existing.owner !== config.owner ||
      existing.host !== config.host)
  )
    throw Error(
      "This installation is already bound to another role, profile or home. Check the original settings.",
    );
  if (
    !existing &&
    config.role === "laptop" &&
    db.prepare("SELECT 1 FROM feeds LIMIT 1").get()
  )
    throw Error(
      "A laptop replica must start in its own empty library. Keep the existing database intact.",
    );
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(config.owner))
    throw Error("Invalid hybrid profile.");
  new ReadingSync(catalog);
  const identity = existing ?? { ...config, id: randomUUID() };
  catalog.transaction(() => {
    db.exec(`
    CREATE TABLE IF NOT EXISTS replica_meta(name TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS replica_log(seq INTEGER PRIMARY KEY AUTOINCREMENT,topic TEXT NOT NULL,id TEXT NOT NULL, UNIQUE(topic,id));
    CREATE INDEX IF NOT EXISTS replica_pages ON replica_log(topic,seq);
    CREATE TABLE IF NOT EXISTS replica_ids(kind TEXT,local TEXT,remote TEXT,base TEXT,PRIMARY KEY(kind,local),UNIQUE(kind,remote));
    CREATE TABLE IF NOT EXISTS replica_receipts(client TEXT,resource TEXT,seq INTEGER,remote TEXT,PRIMARY KEY(client,resource));
    CREATE TABLE IF NOT EXISTS replica_article_origin(
      article_id TEXT PRIMARY KEY REFERENCES articles(id), client TEXT NOT NULL,
      upload_seq INTEGER NOT NULL, base TEXT, change_seq INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS replica_choices(article_id TEXT REFERENCES articles(id) ON DELETE CASCADE,revision TEXT,engine TEXT,depth TEXT,result TEXT,UNIQUE(article_id,revision,engine,depth,result));
    CREATE TRIGGER IF NOT EXISTS replica_clear AFTER INSERT ON changes BEGIN
      DELETE FROM replica_choices WHERE article_id=NEW.article_id AND revision!=json_extract(NEW.metadata,'$.revision');
    END;`);
    if (existing) return;
    db.prepare("INSERT INTO settings VALUES('hybrid-installation',?)").run(
      JSON.stringify(identity),
    );
    // Updating a feed lease, HTTP validator or retry time is local operation.
    // The flag suppresses only imports, inside the same SQLite transaction.
    const trigger = (
      name: string,
      on: string,
      topic: string,
      id: string,
      condition = "1",
    ) => {
      db.exec(`CREATE TRIGGER replica_${name} AFTER ${on}
        WHEN (${condition}) AND NOT EXISTS(SELECT 1 FROM replica_meta WHERE name='receiving')
        BEGIN DELETE FROM replica_log WHERE topic='${topic}' AND id=NEW.${id}; INSERT INTO replica_log(topic,id) VALUES('${topic}',NEW.${id}); END`);
    };
    trigger("subscribe", "INSERT ON feeds", "feed", "id");
    trigger(
      "subscribe_change",
      "UPDATE OF active,title,url ON feeds",
      "feed",
      "id",
      "OLD.active!=NEW.active OR OLD.title!=NEW.title OR OLD.url!=NEW.url",
    );
    for (const table of [
      "feed_aliases",
      "subscription_outlines",
      "withdrawn_ids",
      "feed_use",
    ])
      trigger(table, "INSERT ON " + table, "feed", "feed_id");
    trigger("mark", "INSERT ON reading_fields", "extra", "article_id");
    trigger("cache", "INSERT ON ai_cache", "extra", "article_id");
    db.exec(`
      CREATE TRIGGER replica_edition AFTER INSERT ON changes
      WHEN NOT EXISTS(SELECT 1 FROM replica_meta WHERE name='receiving')
      BEGIN
        DELETE FROM replica_log WHERE topic IN ('deny','article') AND id=NEW.article_id;
        INSERT INTO replica_log(topic,id) VALUES(CASE WHEN json_extract(NEW.metadata,'$.withdrawn')
          OR NOT json_extract(NEW.metadata,'$.permissions.retain') OR NOT json_extract(NEW.metadata,'$.permissions.summarise')
          OR json_extract(NEW.metadata,'$.subscriberOnly') THEN 'deny' ELSE 'article' END,NEW.article_id);
      END;
      INSERT INTO replica_log(topic,id) SELECT 'feed',id FROM feeds;
      INSERT INTO replica_log(topic,id) SELECT 'article',id FROM articles;
      INSERT INTO replica_log(topic,id) SELECT 'extra',article_id FROM ai_cache UNION SELECT 'extra',article_id FROM reading_fields;
    `);
  });
  return identity;
}
export class Journal {
  readonly catalog: Catalog;
  readonly config: ReturnType<typeof setup>;
  constructor(catalog: Catalog, config: Config) {
    this.catalog = catalog;
    this.config = setup(catalog, config);
  }
  get db() {
    return this.catalog.db;
  }
  get owner() {
    return this.config.owner;
  }
  get laptop() {
    return this.config.role === "laptop";
  }
  read<T>(key: string): T | undefined {
    const r = this.db
      .prepare("SELECT value FROM replica_meta WHERE name=?")
      .get(key);
    if (r) return JSON.parse(String(r.value));
  }
  write(key: string, value: unknown) {
    if (value === undefined)
      this.db.prepare("DELETE FROM replica_meta WHERE name=?").run(key);
    else
      this.db
        .prepare("INSERT OR REPLACE INTO replica_meta VALUES(?,?)")
        .run(key, JSON.stringify(value));
  }
  remote(kind: string, local: string) {
    const r = this.db
      .prepare("SELECT remote,base FROM replica_ids WHERE kind=? AND local=?")
      .get(kind, local);
    return {
      id: r ? String(r.remote) : local,
      base: r?.base ? String(r.base) : null,
    };
  }
  local(kind: string, remote: string) {
    return String(
      this.db
        .prepare("SELECT local FROM replica_ids WHERE kind=? AND remote=?")
        .get(kind, remote)?.local ?? remote,
    );
  }
  linkId(kind: string, local: string, remote: string, base: string | null) {
    if (
      this.local(kind, remote) !== remote &&
      this.local(kind, remote) !== local
    )
      throw Error("Identity conflict");
    const known = this.remote(kind, local);
    if (known.id !== local && known.id !== remote)
      throw Error("Conflicting peer binding");
    this.db
      .prepare(
        `INSERT INTO replica_ids VALUES(?,?,?,?) ON CONFLICT(kind,local)
      DO UPDATE SET base=excluded.base WHERE remote=excluded.remote`,
      )
      .run(kind, local, remote, base);
  }
  pending() {
    return Number(
      this.db.prepare("SELECT count(*) n FROM replica_log").get()!.n,
    );
  }
  head() {
    return Number(
      this.db
        .prepare("SELECT seq FROM sqlite_sequence WHERE name='replica_log'")
        .get()?.seq ?? 0,
    );
  }
}
