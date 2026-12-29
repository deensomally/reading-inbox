import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Catalog, Feed } from "./catalog.ts";
import { digest } from "./types.ts";
import { plan, stopped, latestInbox } from "./preparation-store.ts";

type ManualRequest = {
  id: string;
  revision: string;
  seq: number;
  issued: number;
};
function valid(request?: ManualRequest): request is ManualRequest {
  const now = Date.now();
  return (
    !!request &&
    typeof request.id === "string" &&
    /^[a-f0-9]{64}$/.test(request.revision) &&
    Number.isSafeInteger(request.seq) &&
    request.seq > 0 &&
    Number.isSafeInteger(request.issued) &&
    request.issued <= now &&
    now - request.issued <= 3600000
  );
}
function readOnce(dir: string) {
  try {
    const request = JSON.parse(
      readFileSync(join(dir, "description-once.json"), "utf8"),
    );
    if (valid(request)) return request;
  } catch {
    // Normal delivery does not need an additional request.
  }
}
export type DescriptionScope = {
  once?: ManualRequest;
  feed: string;
  items: { id: string; source: string; revision: string }[];
};

export function descriptionScope(dir: string): DescriptionScope | undefined {
  const path = join(dir, "description-request.json");
  if (!existsSync(path)) return;
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    if (
      typeof value.feed === "string" &&
      Array.isArray(value.items) &&
      value.items.length <= 24 &&
      value.items.every(
        (x: DescriptionScope["items"][number]) =>
          typeof x.id === "string" &&
          /^[a-f0-9]{64}$/.test(x.source) &&
          /^[a-f0-9]{64}$/.test(x.revision),
      )
    )
      return { feed: value.feed, items: value.items, once: readOnce(dir) };
  } catch {
    // A bad local request must leave collection and publisher restrictions intact.
  }
}

// A one-time selection of existing deliveries. No network access, page retrieval,
// alternate endpoints, changes to the poll schedule or saved source text.
export class DescriptionInbox {
  private pending = new Map<
    string,
    {
      revision: string;
      text: string[];
      restate: boolean;
      expiry: ReturnType<typeof setTimeout>;
    }
  >();
  private readonly catalog: Catalog;
  private readonly owner: string;
  private readonly scope: DescriptionScope;
  constructor(catalog: Catalog, owner: string, scope: DescriptionScope) {
    this.catalog = catalog;
    this.owner = owner;
    this.scope = scope;
  }
  begin(f: Feed) {
    if (
      f.owner !== this.owner ||
      f.id !== this.scope.feed ||
      !f.active ||
      f.paused
    )
      return;
    const selected = new Map(this.scope.items.map((x) => [x.source, x]));
    const input = new Map<string, string[]>();
    const once = this.scope.once;
    return {
      accept: (source: string, url: string, paragraphs: string[]) => {
        const x = selected.get(digest(source));
        if (
          !x ||
          !url.startsWith("https://") ||
          new URL(url).origin !== new URL(f.validator_url).origin
        )
          return false;
        if (
          !this.catalog.db
            .prepare("SELECT 1 FROM articles WHERE id=? AND feed_id=?")
            .get(x.id, f.id)
        )
          return false;
        const a = this.catalog.article(this.owner, x.id);
        if (
          a.withdrawn ||
          a.feedId !== f.id ||
          a.url !== url ||
          a.sourceId !== source ||
          a.subscriberOnly ||
          a.permissions.retain ||
          a.permissions.display ||
          (!a.descriptionOnly && a.revision !== x.revision)
        )
          return false;
        if (
          !a.descriptionOnly ||
          (valid(once) && once.id === x.id && once.revision === a.revision)
        )
          input.set(x.id, paragraphs);
        return { id: x.id, revision: x.revision };
      },
      commit: () => {
        const p = plan(this.catalog.db, this.owner);
        this.clear();
        if (!p.enabled || !p.options.continuous || p.options.paused) return;
        for (const [id, text] of input) {
          const a = this.catalog.article(this.owner, id);
          if (
            !a.descriptionOnly ||
            a.withdrawn ||
            a.subscriberOnly ||
            a.permissions.retain ||
            a.permissions.display ||
            a.feedId !== f.id
          )
            continue;
          if (
            this.catalog.db
              .prepare(
                "SELECT 1 FROM ai_cache WHERE article_id=? AND revision=? AND json_extract(result,'$.depth')='essence'",
              )
              .get(id, a.revision)
          )
            continue;
          const row = this.catalog.db
            .prepare(
              "SELECT lease,reason FROM essence_jobs WHERE owner=? AND article_id=?",
            )
            .get(this.owner, id);
          if (!row || row.lease) continue;
          const restate = !!row.reason;
          if (restate) {
            // A fresh, explicit manual request may release just one rejected
            // input. Keep the failure marker, attempt count and old samples.
            if (
              !valid(once) ||
              once.id !== id ||
              once.revision !== a.revision ||
              row.reason !== "invalid_summary"
            )
              continue;
            const allowed = this.catalog.db
              .prepare(
                `UPDATE essence_jobs SET due=0
               WHERE owner=? AND article_id=? AND change_seq=? AND reason='invalid_summary'
               AND lease IS NULL AND preview IS NULL AND due=? AND attempts=1
               AND article_id IN (SELECT article_id FROM (${latestInbox(this.catalog.db)}))
               AND EXISTS(SELECT 1 FROM continuous_failures x WHERE x.article_id=essence_jobs.article_id AND x.change_seq=essence_jobs.change_seq)`,
              )
              .run(this.owner, id, once.seq, stopped, this.owner);
            if (allowed.changes !== 1) continue;
          }
          const expiry = setTimeout(
            () => this.pending.delete(id),
            10 * 60 * 1000,
          );
          expiry.unref();
          this.pending.set(id, { revision: a.revision, text, restate, expiry });
        }
      },
    };
  }
  take(owner: string, id: string, revision: string) {
    const item = this.pending.get(id);
    if (owner !== this.owner || !item || item.revision !== revision) return;
    clearTimeout(item.expiry);
    this.pending.delete(id);
    return { text: item.text, restate: item.restate };
  }
  clear() {
    for (const item of this.pending.values()) clearTimeout(item.expiry);
    this.pending.clear();
  }
}
