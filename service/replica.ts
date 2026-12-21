import { setImmediate as yieldToReader } from "node:timers/promises";
import {
  type SnapshotCheck,
  snapshotChecks,
  finishUpload,
  completedSnapshots,
  resolveOffline,
} from "./arrival-upgrade.ts";
import { randomUUID } from "node:crypto";
import {
  isPreferences,
  type ReadingPreferences,
} from "../shared/reading-preferences.ts";
import { EssenceEditions, permittedLocally } from "./essence-edition.ts";
import type { BatchCommand, BatchStatus } from "../shared/manual.ts";
import { validateBatch } from "./manual.ts";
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
  | {
      action: "head";
      complete?: boolean;
      depths?: ReadingPreferences;
      checkSnapshots?: SnapshotCheck[];
    }
  | { action: "manual"; command: BatchCommand }
  | { action: "window-hint" }
  | { action: "prepare"; demand: Demand }
  | { action: "pull"; topic: Topic; cursor: number; until: number }
  | { action: "push"; topic: Topic; items: Item[] }
  | { action: "refresh"; id: string }
  | {
      action: "claim";
      id: string;
      revision: string;
      depth: Depth;
      claimId?: string;
      depths?: ReadingPreferences;
    };
type Page = { items: Item[]; cursor: number };
type Ack = { seq: number; id: string };
const pageSize = 40;
const safe = (v: number) => Number.isSafeInteger(v) && v >= 0;
const resource = (topic: Topic) => (topic === "feed" ? "feed" : "article");
const syncAgain = () =>
  new FeedError(
    "sync_again",
    "A newer edit is waiting. Sync will resume automatically.",
    409,
  );

export class Replica extends Records {
  readonly link: Link;
  preparation?: Preparation;
  private timer?: ReturnType<typeof setInterval>;
  private active?: Promise<void>;
  private issue?: string;
  private claims = new Map<string, { expires: number; claimId?: string }>();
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
  // Claims are valid only while the requested stage stays enabled. An
  // interrupted, cancelled task from before an off/on change cannot block a
  // fresh explicit request or grant a stale laptop permission to start.
  private claimKey(id: string, revision: string, depth: Depth) {
    const clock =
      depth === "essence"
        ? 0
        : this.catalog.depths.read(this.owner)[depth].clock;
    return [id, revision, depth, clock].join("/");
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
        this.claims.delete(this.claimKey(id, s.revision, s.depth));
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
  private lastReady?: string;
  async forwardBatch(input: BatchCommand): Promise<BatchStatus> {
    validateBatch(input);
    const positions: number[] = [];
    let command = input,
      unmatched = false;
    if (input.action === "scan" || input.action === "start") {
      const local = new EssenceEditions(this.db);
      const editions = [];
      for (const [i, { id, revision }] of input.editions.entries()) {
        if (i && i % 8 === 0) await yieldToReader();
        const ref = this.remote("article", id);
        const row = local.get(this.owner, id);
        if (
          !row?.active ||
          !permittedLocally(row.article) ||
          local.saved(this.owner, row.article)
        )
          continue;
        if (ref.base !== revision || row.article.revision !== revision) {
          unmatched = true;
          continue;
        }
        positions.push(i);
        editions.push({ id: ref.id, revision });
      }
      command = { ...input, editions };
    }
    let status: BatchStatus;
    try {
      status = await this.link.call<BatchStatus>(
        { action: "manual", command },
        8000,
      );
    } catch {
      throw new FeedError(
        "home_unavailable",
        "Home PC unavailable. Reconnect to check preparation.",
        503,
      );
    }
    if (unmatched) status.unmatched = true;
    if (status.positions) {
      status.positions = status.positions.map((i) => {
        requirePeer(safe(i) && i < positions.length);
        return positions[i];
      });
    }
    // Expedite normal cache replication as each accepted result appears.
    if (status.batch?.ready) {
      const key = status.batch.id + "/" + status.batch.ready;
      if (this.lastReady !== key) {
        this.lastReady = key;
        void this.sync();
      }
    }
    return status;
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
        const checks = op.checkSnapshots;
        if (checks !== undefined)
          requirePeer(
            Array.isArray(checks) &&
              checks.length <= 256 &&
              checks.every(
                (c) =>
                  uuid(c?.id) &&
                  (op.complete === true
                    ? typeof c.collected === "boolean" &&
                      c.through === undefined
                    : c.collected === false &&
                      typeof c.through === "number" &&
                      safe(c.through)),
              ),
          );
        if (op.complete === true) finishUpload(this, client, checks);
        return {
          head: this.head(),
          ...(checks && {
            completedSnapshots: completedSnapshots(this, checks),
          }),
          ...(op.depths !== undefined && {
            depths: this.catalog.depths.exchange(this.owner, op.depths),
          }),
        };
      }
      if (op.action === "manual") {
        if (!this.preparation || this.laptop)
          throw new FeedError("unsupported", "Preparation unavailable.", 409);
        return this.preparation.manual.command(this.owner, op.command);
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
        requirePeer(
          uuid(op.id) &&
            summaryDepths.includes(op.depth) &&
            (!op.claimId || uuid(op.claimId)),
        );
        if (op.depth !== "essence") {
          const depths =
            op.depths === undefined
              ? this.catalog.depths.read(this.owner)
              : this.catalog.depths.exchange(this.owner, op.depths);
          if (
            !depths[op.depth].enabled ||
            (op.depths && op.depths[op.depth].clock !== depths[op.depth].clock)
          )
            return { status: "disabled", depths };
        }
        const article = this.catalog.article(this.owner, op.id);
        if (article.revision !== op.revision) return { status: "changed" };
        const key = this.claimKey(op.id, op.revision, op.depth);
        const existing = this.claims.get(key);
        if (
          this.ai.inUse(this.owner, op.id, op.revision, op.depth) ||
          (existing &&
            existing.expires > Date.now() &&
            (!op.claimId || existing.claimId !== op.claimId))
        )
          return { status: "busy" };
        if (this.ai.hasSaved(this.owner, op.id, op.revision, op.depth))
          return { status: "cached" };
        for (const [k, { expires }] of this.claims)
          if (expires <= Date.now()) this.claims.delete(k);
        this.claims.set(key, {
          expires: Date.now() + 190000,
          claimId: op.claimId,
        });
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
      this.write("updated", Date.now());
      return result;
    });
  }
  private async push(topic: Topic) {
    for (;;) {
      const { items } = this.page(topic, 0, this.head());
      if (!items.length) return;
      // A poll can finish while the previous peer request is in flight.
      // Leave its journal intact for the next check, before any upload
      // can advance the very feed sequence needed to verify that poll.
      if (snapshotChecks(this, "offline").length) throw syncAgain();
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
  // The two clocks fit in the existing authenticated handshake. They
  // converge even with an empty library, a lost reply or a restored cursor.
  private async exchangeHead(complete = false, check: SnapshotCheck[] = []) {
    const {
      head,
      depths,
      completedSnapshots = [],
    } = await this.link.call<{
      head: number;
      completedSnapshots?: string[];
      depths?: ReadingPreferences;
    }>(
      {
        action: "head",
        complete,
        ...(check.length && { checkSnapshots: check }),
        depths: this.catalog.depths.read(this.owner),
      },
      4000,
    );
    requirePeer(
      safe(head) &&
        Array.isArray(completedSnapshots) &&
        completedSnapshots.length <= check.length &&
        completedSnapshots.every((id) => check.some((c) => c.id === id)),
    );
    if (depths !== undefined) this.catalog.depths.exchange(this.owner, depths);
    return { head, completedSnapshots };
  }
  private async transfer() {
    const offline = snapshotChecks(this, "offline");
    const start = await this.exchangeHead(false, offline);
    const { head } = start;
    if (topics.some((t) => (this.read<number>(t) ?? 0) > head))
      throw new FeedError(
        "restore",
        "Home history moved backwards. Check backups before reconciling.",
        409,
      );
    resolveOffline(this, offline, start.completedSnapshots);
    for (const topic of topics) await this.push(topic);
    const { head: until, completedSnapshots } = await this.exchangeHead(
      true,
      snapshotChecks(this, "transfer"),
    );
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
              throw syncAgain();
            this.apply(item);
          }
          this.write("receiving", undefined);
          this.write(topic, page.cursor);
        });
        cursor = page.cursor;
      }
    }
    // A confirmed publisher snapshot still needs every page delivered.
    // A failed transfer will ask again, even after a process restart.
    this.catalog.transaction(() => {
      for (const id of completedSnapshots)
        this.catalog.arrivals.peerFeed(
          this.local("feed", id),
          "home",
          false,
          true,
        );
      this.catalog.arrivals.peerComplete("home");
      this.write("updated", Date.now());
    });
  }
  rescan() {
    // Re-read all authoritative rows without resetting pairing, removing
    // outbox entries, or treating a missing row as a deletion.
    requirePeer(this.laptop && this.link.paired && !this.active);
    this.catalog.transaction(() => {
      for (const topic of topics) this.write(topic, undefined);
      this.write("updated", undefined);
      this.db.exec("DELETE FROM legacy_snapshots");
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
        (this.claims.get(this.claimKey(id, revision, depth))?.expires ?? 0) >
        Date.now()
      )
        throw busy();
      return;
    }
    if (!this.link.paired) return;
    const ref = this.remote("article", id);
    const prefs = this.catalog.depths.read(this.owner);
    if (ref.base !== revision) {
      if (depth === "essence") return;
      // There is no common edition to claim yet. Repeat the idempotent
      // preference handshake once if its acknowledgement may have been
      // lost. An actually offline laptop keeps the last local choices.
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await this.exchangeHead();
          break;
        } catch (error) {
          if (error instanceof FeedError) {
            if (error.code !== "unpaired_replica") throw error;
            break;
          }
        }
      }
      this.catalog.depths.check(this.owner, depth, prefs[depth].clock);
      return;
    }
    const op: Operation = {
      action: "claim",
      id: ref.id,
      revision,
      depth,
      claimId: randomUUID(),
      ...(depth !== "essence" && { depths: prefs }),
    };
    let result: { status: string; depths?: ReadingPreferences };
    try {
      result = await this.link.call(op, 3500);
    } catch (e) {
      if (e instanceof FeedError && e.code !== "unpaired_replica") throw e;
      if (depth === "essence" || e instanceof FeedError) return;
      // A lost reply may have carried a changed choice or a cache hit.
      // Reconcile before proceeding. A fully disconnected laptop uses
      // its last known preferences and its own permission checks.
      await this.sync();
      this.catalog.depths.check(this.owner, depth, prefs[depth].clock);
      if (this.issue || this.ai.hasSaved(this.owner, id, revision, depth))
        return;
      // Refresh the same claim once. If home still cannot confirm it,
      // avoid duplicating known connected work.
      try {
        result = await this.link.call(op, 3500);
      } catch {
        throw busy();
      }
    }
    if (result.status === "disabled") {
      requirePeer(isPreferences(result.depths));
      this.catalog.depths.exchange(this.owner, result.depths);
      throw new FeedError(
        "depth_disabled",
        "Reading preferences changed. Return to Essence or Original.",
        409,
      );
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
