import { setImmediate as yieldToReader } from "node:timers/promises";
import {
  batchSizes,
  pending,
  type Batch,
  type BatchCommand,
  type BatchStatus,
  type Candidates,
} from "../shared/manual.ts";
import { candidateLimit } from "../shared/preparation.ts";
import type { Catalog } from "./catalog.ts";
import { EssenceEditions, exclusion, otherRoute } from "./essence-edition.ts";
import {
  attemptLimit,
  plan,
  stopped,
  used,
  remaining,
} from "./preparation-store.ts";
import { FeedError } from "./types.ts";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const identity = (s: string) => typeof s === "string" && uuid.test(s);
export function validateBatch(c: BatchCommand) {
  if (c?.action === "status") return;
  if (c?.action === "cancel" && identity(c.id)) return;
  if (
    (c?.action === "scan" ||
      (c?.action === "start" &&
        identity(c.id) &&
        (c.previous === null || identity(c.previous)) &&
        batchSizes.includes(c.size))) &&
    Array.isArray(c.editions) &&
    c.editions.length <= (c.action === "start" ? c.size : candidateLimit) &&
    c.editions.every(
      (e) =>
        e &&
        identity(e.id) &&
        typeof e.revision === "string" &&
        /^[a-f0-9]{64}$/.test(e.revision),
    )
  )
    return;
  throw new FeedError("invalid_batch", "Choose a valid set of editions.", 400);
}

type Phase = "queued" | "generating" | "checking";
type Item = {
  article_id: string;
  change_seq: number;
  revision: string;
  outcome: string | null;
  current_seq: number | null;
  active: number;
  due: number;
  attempts: number;
  lease: string | null;
  has_preview: number;
  cached: number;
};
function blocked(row: NonNullable<ReturnType<EssenceEditions["get"]>>) {
  return (
    !otherRoute(row) &&
    (row.due === stopped || (!row.lease && row.attempts >= attemptLimit))
  );
}

// Only the latest batch and its <= 20 references are needed. Its identity is
// also a compare-and-set token: a second tab, a delayed submission and an
// ambiguous reply can never turn one decision into two batches.
export class ManualBatches {
  private readonly catalog: Catalog;
  private readonly now: () => number;
  private readonly editions: EssenceEditions;
  private readonly phase: (owner: string, id: string) => Phase;
  private readonly stop: (owner: string, id: string) => void;
  constructor(
    catalog: Catalog,
    now: () => number,
    phase: ManualBatches["phase"],
    stop: ManualBatches["stop"],
  ) {
    this.catalog = catalog;
    this.now = now;
    this.editions = new EssenceEditions(catalog.db);
    this.phase = phase;
    this.stop = stop;
  }
  private eligible(owner: string, { id, revision }: Candidates[number]) {
    const r = this.editions.get(owner, id);
    if (
      r?.active &&
      r.article.revision === revision &&
      !blocked(r) &&
      !this.editions.saved(owner, r.article) &&
      !exclusion(r.article, plan(this.catalog.db, owner).options.continuous)
    )
      return r;
  }
  private progress(owner: string): Batch | undefined {
    const db = this.catalog.db;
    const header = db
      .prepare("SELECT * FROM manual_batch WHERE owner=?")
      .get(owner);
    if (!header) return;
    const batch: Batch = {
      id: String(header.id),
      requested: header.requested as Batch["requested"],
      selected: 0,
      processed: 0,
      ready: 0,
      skipped: 0,
      cancelled: 0,
      phase: "queued",
    };
    // Resolve foreground wins, replica cache arrivals, lost leases, publisher
    // changes and rejection even if the worker stopped between commits.
    // Selection was validated against this exact change_seq. The delivery
    // trigger replaces the job on every edition or permission change.
    // Don't parse every queued article on every phone poll. Recheck any
    // possible cache hit here and always guard the source again at dispatch.
    const items = db
      .prepare(
        `SELECT m.*,j.change_seq current_seq,f.active,
      j.due,j.attempts,j.lease,j.preview IS NOT NULL has_preview,
      EXISTS(SELECT 1 FROM ai_cache c WHERE c.article_id=m.article_id AND c.revision=m.revision
        AND json_extract(c.result,'$.depth')='essence') cached
      FROM manual_editions m
      LEFT JOIN essence_jobs j ON j.owner=m.owner AND j.article_id=m.article_id
      LEFT JOIN articles a ON a.id=m.article_id
      LEFT JOIN feeds f ON f.id=a.feed_id AND f.owner=m.owner
      WHERE m.owner=? ORDER BY m.rank`,
      )
      .all(owner) as Item[];
    const settle = db.prepare(
      "UPDATE manual_editions SET outcome=? WHERE owner=? AND article_id=?",
    );
    for (const item of items) {
      batch.selected++;
      const id = item.article_id;
      if (item.outcome === "cancelled") {
        batch.cancelled++;
        continue;
      }
      if (item.outcome === "skipped") {
        batch.skipped++;
        continue;
      }
      const same = item.current_seq === item.change_seq;
      const row =
        same && item.cached ? this.editions.get(owner, id) : undefined;
      const accepted =
        row?.article.revision === item.revision &&
        this.editions.saved(owner, row.article);
      if (accepted) {
        batch.ready++;
        if (!item.outcome) settle.run("ready", owner, id);
      } else if (
        item.outcome ||
        !same ||
        !item.active ||
        item.has_preview ||
        item.due === stopped ||
        (!item.lease && item.attempts >= attemptLimit)
      ) {
        batch.skipped++;
        settle.run("skipped", owner, id);
      } else {
        const phase = this.phase(owner, id);
        if (phase !== "queued") batch.phase = phase;
      }
    }
    batch.processed = batch.ready + batch.skipped;
    if (batch.cancelled) batch.phase = "cancelled";
    else if (batch.processed === batch.selected) batch.phase = "completed";
    return batch;
  }

  status(owner: string): BatchStatus {
    const db = this.catalog.db;
    const { enabled, options } = plan(db, owner);
    return {
      enabled,
      automaticPaused:
        options.paused ||
        (!options.fresh && !options.history && !options.continuous),
      remainingMs: remaining(options, used(db, this.now())),
      batch: this.progress(owner),
    };
  }

  async command(owner: string, input: BatchCommand): Promise<BatchStatus> {
    validateBatch(input);
    if (input.action === "status") return this.status(owner);
    if (input.action === "scan") {
      const positions: number[] = [];
      for (const [i, e] of input.editions.entries()) {
        if (i && i % 8 === 0) await yieldToReader();
        if (this.eligible(owner, e)) positions.push(i);
        if (positions.length === 20) break;
      }
      return { ...this.status(owner), positions };
    }
    const db = this.catalog.db;
    const result = this.catalog.transaction(() => {
      const status = this.status(owner);
      if (input.action === "cancel") {
        if (input.id !== status.batch?.id || !pending(status.batch))
          return status;
        db.prepare(
          "UPDATE manual_editions SET outcome='cancelled' WHERE owner=? AND outcome IS NULL",
        ).run(owner);
        return this.status(owner);
      }
      if (
        (status.batch?.id ?? null) !== input.previous ||
        input.id === status.batch?.id ||
        pending(status.batch) ||
        !status.enabled ||
        !status.remainingMs
      )
        return status;
      db.prepare("DELETE FROM manual_editions WHERE owner=?").run(owner);
      db.prepare("INSERT OR REPLACE INTO manual_batch VALUES(?,?,?)").run(
        owner,
        input.id,
        input.size,
      );
      const insert = db.prepare(
        "INSERT OR IGNORE INTO manual_editions(owner,rank,article_id,change_seq,revision) VALUES(?,?,?,?,?)",
      );
      const clear = db.prepare(
        "UPDATE essence_jobs SET preview=NULL,reason=NULL,attempts=0,due=0 WHERE owner=? AND article_id=? AND change_seq=? AND lease IS NULL",
      );
      for (const [i, e] of input.editions.entries()) {
        const row = this.eligible(owner, e);
        if (!row) continue;
        if (otherRoute(row)) clear.run(owner, e.id, row.seq);
        insert.run(owner, i, e.id, row.seq, e.revision);
      }
      return this.status(owner);
    });
    if (
      input.action === "cancel" &&
      result.batch?.id === input.id &&
      result.batch.cancelled
    )
      this.stop(owner, input.id);
    return result;
  }

  next(owner: string, now: number) {
    const db = this.catalog.db;
    if (
      !db
        .prepare(
          "SELECT 1 FROM manual_editions WHERE owner=? AND outcome IS NULL",
        )
        .get(owner)
    )
      return;
    // Check an imported cache or a changed edition before acquiring a lease.
    const batch = this.progress(owner);
    if (!pending(batch)) return;
    return db
      .prepare(
        `SELECT j.article_id,b.id batch FROM manual_editions m
      JOIN manual_batch b ON b.owner=m.owner
      JOIN essence_jobs j ON j.owner=m.owner AND j.article_id=m.article_id AND j.change_seq=m.change_seq
      WHERE m.owner=? AND m.outcome IS NULL AND j.preview IS NULL AND j.due<=?
      ORDER BY m.rank LIMIT 1`,
      )
      .get(owner, now);
  }
  contains(owner: string, batch: string, id: string) {
    return !!this.catalog.db
      .prepare(
        `SELECT 1 FROM manual_editions m JOIN manual_batch b ON b.owner=m.owner
        WHERE m.owner=? AND b.id=? AND m.article_id=? AND m.outcome IS NULL`,
      )
      .get(owner, batch, id);
  }
}
