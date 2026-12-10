import { randomUUID } from "node:crypto";
import { Catalog } from "./catalog.ts";
import { FeedError } from "./types.ts";
import type { Summaries } from "./summaries.ts";
import type { StageSummary } from "../shared/summary.ts";

// One background dispatch at a time, on a separate timer from the feed collector.
export class EssenceQueue {
  private db: Catalog;
  private summaries: Summaries;
  private timer?: ReturnType<typeof setInterval>;
  private active?: Promise<void>;
  private now: () => number;
  constructor(db: Catalog, summaries: Summaries, now = Date.now) {
    this.db = db;
    this.summaries = summaries;
    this.now = now;
    const engine = summaries.routingVersion;
    db.transaction(() => {
      const previous = db.db
        .prepare("SELECT value FROM settings WHERE name='essence-engine'")
        .get();
      if (previous?.value !== engine) {
        db.db.exec(
          "UPDATE essence_jobs SET preview=NULL,reason=NULL,due=0,lease=NULL,attempts=0",
        );
        db.db
          .prepare("INSERT OR REPLACE INTO settings VALUES('essence-engine',?)")
          .run(engine);
      }
    });
  }
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick().catch(() => {}), 750);
    this.timer.unref();
  }
  async stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.active;
  }
  tick() {
    if (!this.active)
      this.active = this.work().finally(() => {
        this.active = undefined;
      });
    return this.active;
  }
  private async work() {
    const db = this.db.db,
      now = this.now(),
      lease = randomUUID();
    // The lease and compare-and-set on completion tolerate another worker,
    // a crash, and a publisher change while the provider is answering.
    if (
      !db
        .prepare(
          "SELECT 1 FROM essence_jobs WHERE preview IS NULL AND due<=? LIMIT 1",
        )
        .get(now)
    )
      return;
    const job = db
      .prepare(
        `UPDATE essence_jobs SET lease=?,due=?,attempts=attempts+1 WHERE article_id=(
      SELECT j.article_id FROM essence_jobs j LEFT JOIN ai_preferences p ON j.owner=p.owner
      WHERE j.preview IS NULL AND j.due<=? AND coalesce(p.enabled,1)=1
      ORDER BY j.priority DESC,j.article_id LIMIT 1)
      RETURNING article_id,owner,attempts`,
      )
      .get(lease, now + 300000, now);
    if (!job) return;
    const owner = String(job.owner),
      id = String(job.article_id);
    try {
      const revision = this.db.article(owner, id).revision;
      const summary = await this.summaries.request(
        owner,
        id,
        revision,
        "essence",
      );
      db.prepare(
        "UPDATE essence_jobs SET preview=?,lease=NULL,reason=NULL WHERE article_id=? AND lease=?",
      ).run(JSON.stringify(summary), id, lease);
    } catch (e) {
      const code = e instanceof FeedError ? e.code : "provider_failure";
      let due =
        now +
        Math.min(3600000, 30000 * 2 ** Math.min(7, Number(job.attempts) - 1));
      if (
        [
          "ineligible",
          "source_limit",
          "insufficient_evidence",
          "invalid_summary",
          "verification_unavailable",
          "invalid_usage",
          "not_found",
        ].includes(code)
      )
        due = Number.MAX_SAFE_INTEGER;
      if (code === "budget") {
        const date = new Date(now);
        due = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
      }
      if (e instanceof FeedError && e.retryAt) due = Math.max(due, e.retryAt);
      db.prepare(
        "UPDATE essence_jobs SET due=?,lease=NULL,reason=? WHERE article_id=? AND lease=?",
      ).run(due, code, id, lease);
    }
  }
  previews(owner: string, ids: string[]) {
    const ready = this.db.db.prepare(
      "SELECT preview FROM essence_jobs WHERE owner=? AND article_id=? AND preview IS NOT NULL",
    );
    return ids.flatMap((id) => {
      const row = ready.get(owner, id);
      if (!row) return [];
      const summary = JSON.parse(String(row.preview)) as StageSummary;
      return [{ id, summary }];
    });
  }
}
