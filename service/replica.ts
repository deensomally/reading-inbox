import { EssenceEditions, permittedLocally } from "./essence-edition.ts";
import { validateDemand, type Preparation } from "./preparation.ts";
import type {
  Demand,
  PreparationHint,
  PreparedWindow,
} from "../shared/preparation.ts";
import { topics, type Topic, type Config } from "./replica-log.ts";
import { Records, requirePeer, uuid, type Item } from "./replica-records.ts";
import { Link, type Send, type Wire, maxBytes } from "./replica-link.ts";
import { FeedError } from "./types.ts";
import type { Catalog } from "./catalog.ts";
import type { Poller } from "./poller.ts";
import type { LocalQwen } from "./local-qwen.ts";
import { summaryDepths, type Depth } from "../shared/summary.ts";

export type Operation =
  | { action: "head"; complete?: boolean }
  | { action: "window-hint" }
  | { action: "prepare"; demand: Demand }
  | { action: "pull"; topic: Topic; cursor: number; until: number }
  | { action: "push"; topic: Topic; items: Item[] }
  | { action: "refresh"; id: string }
  | { action: "claim"; id: string; revision: string; depth: Depth };
type Page = { items: Item[]; cursor: number };
type Ack = { seq: number; id: string };
const pageSize = 40;
const safe = (v: number) => Number.isSafeInteger(v) && v >= 0;
const resource = (topic: Topic) => (topic === "feed" ? "feed" : "article");

export class Replica extends Records {
  readonly link: Link;
  preparation?: Preparation;
  private timer?: ReturnType<typeof setInterval>;
  private active?: Promise<void>;
  private issue?: string;
  private claims = new Map<string, number>();
  private poller: Poller;
  private ai: LocalQwen;
  constructor(
    catalog: Catalog,
    config: Config,
    ai: LocalQwen,
    poller: Poller,
    send?: Send,
    terms?: ReadonlyMap<string, string>,
    now?: () => number,
  ) {
    super(catalog, config, terms, now);
    this.link = new Link(this, send);
    this.poller = poller;
    this.ai = ai;
    ai.coordinate = (owner, id, revision, depth) =>
      owner === this.owner
        ? this.coordinate(id, revision, depth)
        : Promise.resolve();
  }
  status() {
    return {
      role: this.config.role,
      paired: this.link.paired,
      updated: this.read<number>("updated"),
      syncing: !!this.active,
      pending: this.laptop ? this.pending() : 0,
      issue: this.issue,
      alternates: this.db
        .prepare("SELECT count(*) n FROM replica_choices")
        .get()!.n,
    };
  }
  start() {
    if (!this.laptop || this.timer) return;
    void this.sync();
    this.timer = setInterval(() => void this.sync(), 20000);
    this.timer.unref();
  }
  async stop() {
    clearInterval(this.timer);
    this.link.close();
    await this.active;
  }
  private page(topic: Topic, cursor: number, until: number) {
    const query =
      topic === "feed"
        ? "SELECT l.seq,l.id FROM replica_log l JOIN feeds f ON f.id=l.id"
        : "SELECT l.seq,l.id FROM replica_log l JOIN articles a ON a.id=l.id JOIN feeds f ON a.feed_id=f.id";
    const rows = this.db
      .prepare(
        query +
          " WHERE f.owner=? AND l.topic=? AND l.seq>? AND l.seq<=? ORDER BY l.seq LIMIT ?",
      )
      .all(this.owner, topic, cursor, until, pageSize + 1);
    const items: Item[] = [];
    let bytes = 0;
    for (const row of rows) {
      if (items.length === pageSize) break;
      const id = String(row.id);
      const item = {
        seq: Number(row.seq),
        base: this.remote(resource(topic), id).base,
        data: this.pack(topic, id),
      };
      const size = Buffer.byteLength(JSON.stringify(item));
      requirePeer(size < maxBytes - 4096);
      if (items.length && bytes + size > 1024 * 1024) break;
      bytes += size;
      items.push(item);
    }
    return {
      items,
      cursor: items.length === rows.length ? until : items.at(-1)!.seq,
    };
  }
  private receive(client: string, topic: Topic, item: Item): Ack {
    const { data, seq } = item;
    requirePeer(
      data.kind === (topic === "deny" ? "article" : topic) &&
        uuid(data.id) &&
        safe(seq),
    );
    const key = data.kind + "/" + data.id;
    const prior = this.db
      .prepare(
        "SELECT seq,remote FROM replica_receipts WHERE client=? AND resource=?",
      )
      .get(client, key);
    if (prior && Number(prior.seq) >= seq) {
      requirePeer(prior.seq === seq);
      return { id: String(prior.remote), seq };
    }
    const id = this.apply(item, client);
    this.db
      .prepare("INSERT OR REPLACE INTO replica_receipts VALUES(?,?,?,?)")
      .run(client, key, seq, id);
    // Echo the authoritative winner even if a stale upload changed no rows.
    let echo = topic;
    if (data.kind === "extra") {
      for (const s of data.readings)
        this.claims.delete(id + "/" + s.revision + "/" + s.depth);
    }
    if (data.kind === "article") {
      const a = this.catalog.article(this.owner, id);
      echo =
        a.withdrawn ||
        !a.permissions.retain ||
        !a.permissions.summarise ||
        a.subscriberOnly
          ? "deny"
          : "article";
      this.db
        .prepare(
          "DELETE FROM replica_log WHERE topic IN ('deny','article') AND id=?",
        )
        .run(id);
    }
    this.db
      .prepare("INSERT OR REPLACE INTO replica_log(topic,id) VALUES(?,?)")
      .run(echo, id);
    return { id, seq };
  }
  async windowHint() {
    return this.link.call<PreparationHint>({ action: "window-hint" }, 4000);
  }
  async forwardWindow(input: Demand): Promise<PreparedWindow> {
    validateDemand(input);
    // Never put a transient reading window in the durable outbox. An old,
    // disconnected or revoked peer cannot replay yesterday's reading intent.
    const editions = new EssenceEditions(this.db);
    const mapped = input.editions.flatMap(({ id, revision }, index) => {
      const ref = this.remote("article", id);
      if (!ref.base || ref.base !== revision) return [];
      // Our browser may still be showing yesterday's delivery while an
      // offline restriction, withdrawal or replacement awaits upload.
      const local = editions.get(this.owner, id);
      if (
        !local?.active ||
        local.article.revision !== revision ||
        !permittedLocally(local.article) ||
        editions.opened(this.owner, id)
      )
        return [];
      return [{ index, id: ref.id, revision: ref.base }];
    });
    const answer = await this.link.call<PreparedWindow>(
      {
        action: "prepare",
        demand: {
          view: input.view,
          extend: input.extend,
          ...(input.replace && { replace: true }),
          editions: mapped.map(({ id, revision }) => ({ id, revision })),
        },
      },
      5000,
    );
    requirePeer(
      Array.isArray(answer?.positions) &&
        answer.positions.length <= mapped.length,
    );
    return {
      positions: answer.positions.map((n) => {
        requirePeer(safe(n) && n < mapped.length);
        return mapped[n].index;
      }),
    };
  }
  serve(message: Wire) {
    return this.link.accept(message, (op, client) => {
      if (op.action === "head") {
        if (op.complete === true) this.catalog.arrivals.peerComplete(client);
        return { head: this.head() };
      }
      if (op.action === "window-hint" || op.action === "prepare") {
        const prep = this.preparation;
        if (!prep || this.laptop)
          throw new FeedError("unsupported", "Preparation unavailable.", 409);
        return op.action === "window-hint"
          ? prep.hint(this.owner)
          : prep.demand(this.owner, op.demand);
      }
      if (op.action === "claim") {
        requirePeer(uuid(op.id) && summaryDepths.includes(op.depth));
        const article = this.catalog.article(this.owner, op.id);
        if (article.revision !== op.revision) return { status: "changed" };
        const key = op.id + "/" + op.revision + "/" + op.depth;
        if (
          this.ai.inUse(this.owner, op.id, op.revision, op.depth) ||
          (this.claims.get(key) ?? 0) > Date.now()
        )
          return { status: "busy" };
        if (this.ai.hasSaved(this.owner, op.id, op.revision, op.depth))
          return { status: "cached" };
        for (const [k, expires] of this.claims)
          if (expires <= Date.now()) this.claims.delete(k);
        this.claims.set(key, Date.now() + 190000);
        return { status: "granted" };
      }
      if (op.action === "refresh") {
        requirePeer(uuid(op.id));
        return this.poller.refresh(this.owner, op.id);
      }
      requirePeer(topics.includes(op.topic));
      const result = this.catalog.transaction(() => {
        if (op.action === "pull") {
          requirePeer(
            safe(op.cursor) &&
              safe(op.until) &&
              op.cursor <= op.until &&
              op.until <= this.head(),
          );
          return this.page(op.topic, op.cursor, op.until);
        }
        requirePeer(
          op.action === "push" &&
            Array.isArray(op.items) &&
            op.items.length <= pageSize,
        );
        return op.items.map((i) => this.receive(client, op.topic, i));
      });
      this.catalog.arrivals.peerComplete("home");
    this.write("updated", Date.now());
      return result;
    });
  }
  private async push(topic: Topic) {
    for (;;) {
      const { items } = this.page(topic, 0, this.head());
      if (!items.length) return;
      const acks = await this.link.call<Ack[]>({
        action: "push",
        topic,
        items,
      });
      this.catalog.transaction(() => {
        for (const [i, item] of items.entries()) {
          const ack = acks[i];
          requirePeer(ack.seq === item.seq && uuid(ack.id));
          const kind = resource(topic);
          const id = this.local(kind, item.data.id);
          this.linkId(kind, id, ack.id, item.base);
          // A newer edit during this request has a different sequence.
          this.db.prepare("DELETE FROM replica_log WHERE seq=?").run(item.seq);
        }
      });
    }
  }
  private async transfer() {
    const { head } = await this.link.call<{ head: number }>(
      { action: "head" },
      4000,
    );
    requirePeer(safe(head));
    if (topics.some((t) => (this.read<number>(t) ?? 0) > head))
      throw new FeedError(
        "restore",
        "Home history moved backwards. Check backups before reconciling.",
        409,
      );
    for (const topic of topics) await this.push(topic);
    const until = (
      await this.link.call<{ head: number }>({ action: "head", complete: true })
    ).head;
    requirePeer(safe(until) && until >= head);
    for (const topic of topics) {
      let cursor = this.read<number>(topic) ?? 0;
      while (cursor < until) {
        const page: Page = await this.link.call({
          action: "pull",
          topic,
          cursor,
          until,
        });
        requirePeer(
          safe(page.cursor) &&
            page.cursor > cursor &&
            page.cursor <= until &&
            page.items.length <= pageSize,
        );
        this.catalog.transaction(() => {
          this.write("receiving", true);
          for (const item of page.items) {
            const local = this.local(resource(topic), item.data.id);
            // Never overwrite a laptop edit that arrived in flight.
            if (
              this.db.prepare("SELECT 1 FROM replica_log WHERE id=?").get(local)
            )
              throw new FeedError(
                "sync_again",
                "A newer edit is waiting. Sync will resume automatically.",
                409,
              );
            this.apply(item);
          }
          this.write("receiving", undefined);
          this.write(topic, page.cursor);
        });
        cursor = page.cursor;
      }
    }
    this.catalog.arrivals.peerComplete("home");
    this.write("updated", Date.now());
  }
  rescan() {
    // Re-read all authoritative rows without resetting pairing, removing
    // outbox entries, or treating a missing row as a deletion.
    requirePeer(this.laptop && this.link.paired && !this.active);
    this.catalog.transaction(() => {
      for (const topic of topics) this.write(topic, undefined);
      this.write("updated", undefined);
    });
  }
  sync(): Promise<void> {
    if (!this.laptop || !this.link.paired) return Promise.resolve();
    this.active ??= this.transfer()
      .then(() => {
        this.issue = undefined;
      })
      .catch((e: unknown) => {
        this.issue =
          e instanceof FeedError
            ? e.message
            : "Home unavailable. Reading and edits stay on this laptop. Sync retries automatically.";
      })
      .finally(() => {
        this.active = undefined;
      });
    return this.active;
  }
  async refresh(id: string) {
    // Decide where to refresh before dispatch. Never retry an ambiguous
    // publisher request on a second machine.
    await this.sync();
    if (!this.link.paired || this.issue || this.pending())
      return this.poller.refresh(this.owner, id);
    const result = await this.link.call<Awaited<ReturnType<Poller["refresh"]>>>(
      { action: "refresh", id: this.remote("feed", id).id },
      40000,
    );
    await this.sync();
    return result;
  }
  private async coordinate(id: string, revision: string, depth: Depth) {
    const busy = () =>
      new FeedError(
        "busy",
        "The other installation is preparing this reading. Check again shortly.",
        409,
      );
    if (!this.laptop) {
      if (
        (this.claims.get(id + "/" + revision + "/" + depth) ?? 0) > Date.now()
      )
        throw busy();
      return;
    }
    if (!this.link.paired) return;
    const ref = this.remote("article", id);
    if (!ref.base || ref.base !== revision) return;
    let result: { status: string };
    try {
      result = await this.link.call(
        { action: "claim", id: ref.id, revision, depth },
        3500,
      );
    } catch (e) {
      if (e instanceof FeedError && e.code !== "unpaired_replica") throw e;
      return; // Disconnected foreground work uses only local permissions.
    }
    if (result.status === "granted") return;
    if (result.status === "busy") throw busy();
    await this.sync();
    if (
      result.status === "cached" &&
      this.ai.hasSaved(this.owner, id, revision, depth)
    )
      return;
    throw new FeedError(
      "edition_changed",
      "Check for deliveries before reopening this depth.",
      409,
    );
  }
}
