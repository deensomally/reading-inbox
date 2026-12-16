import { Preparation } from "./preparation.ts";
import { EssenceEditions } from "./essence-edition.ts";
import { PrivateBeta } from "./private-beta.ts";
import { betaPolicy } from "../shared/summary.ts";
import { LocalQwen } from "./local-qwen.ts";
import { randomUUID } from "node:crypto";
import { Catalog } from "./catalog.ts";
import { FeedError } from "./types.ts";
import { Summaries } from "./summaries.ts";
import type { StageSummary } from "../shared/summary.ts";

// One background dispatch at a time, on a separate timer from the feed collector.
export class EssenceQueue {
  readonly preparation?: Preparation;
  private db: Catalog;
  private summaries: Summaries | PrivateBeta | LocalQwen;
  private timer?: ReturnType<typeof setInterval>;
  private active?: Promise<void>;
  private now: () => number;
  constructor(
    db: Catalog,
    summaries: Summaries | PrivateBeta | LocalQwen,
    now = Date.now,
  ) {
    this.db = db;
    this.summaries = summaries;
    this.now = now;
    // Local opt-in has a separate cutoff. Do not requeue old previews or change paid routing.
    if (summaries instanceof LocalQwen) {
      this.preparation = new Preparation(db, summaries, now);
      return;
    }
    const engine = summaries.routingVersion;
    db.transaction(() => {
      const previous = db.db
        .prepare("SELECT value FROM settings WHERE name='essence-engine'")
        .get();
      if (previous?.value !== engine) {
        // Retain historical previews (including correctly labelled simulations) in the beta.
        // Only post-activation deliveries need to be routed to its operating model.
        const enrolled =
          summaries instanceof PrivateBeta
            ? ` WHERE EXISTS (
          SELECT 1 FROM beta_preferences p JOIN article_origins o ON o.article_id=essence_jobs.article_id WHERE p.owner=essence_jobs.owner AND p.enabled=1
          AND p.policy=? AND min(essence_jobs.change_seq,o.fresh_seq)>p.after_seq)`
            : "";
        db.db
          .prepare(
            "UPDATE essence_jobs SET preview=NULL,reason=NULL,due=0,lease=NULL,attempts=0" +
              enrolled,
          )
          .run(...(summaries instanceof PrivateBeta ? [betaPolicy] : []));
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
    if (this.summaries instanceof LocalQwen) this.summaries.cancel();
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
    if (this.preparation) return this.preparation.work();
    const db = this.db.db,
      now = this.now(),
      lease = randomUUID();
    // The lease and compare-and-set on completion tolerate another worker,
    // a crash, and a publisher change while the provider is answering.
    const beta =
      this.summaries instanceof PrivateBeta ? this.summaries : undefined;
    if (beta && !beta.availableForBackground) return;
    const next = beta
      ? `
      SELECT j.article_id FROM beta_preferences p CROSS JOIN essence_jobs j ON j.owner=p.owner AND j.change_seq>p.after_seq
      CROSS JOIN articles a ON a.id=j.article_id CROSS JOIN feeds f ON f.id=a.feed_id
      CROSS JOIN article_origins o ON o.article_id=j.article_id AND o.fresh_seq>p.after_seq
      WHERE p.enabled=1 AND p.policy=? AND f.active=1 AND j.preview IS NULL AND j.due<=?
      ORDER BY a.first_seen DESC,j.priority DESC,j.change_seq DESC LIMIT 1`
      : `SELECT j.article_id FROM essence_jobs j JOIN article_origins o ON o.article_id=j.article_id LEFT JOIN ai_preferences p ON j.owner=p.owner
      WHERE min(o.fresh_seq,j.change_seq)>0 AND j.preview IS NULL AND j.due<=? AND coalesce(p.enabled,1)=1
      ORDER BY j.priority DESC,j.article_id LIMIT 1`;
    // Avoid taking a write lock when there is no eligible work.
    const args = beta ? [betaPolicy, now] : [now];
    if (!db.prepare(next).get(...args)) return;
    const job = db
      .prepare(
        `UPDATE essence_jobs SET lease=?,due=?,attempts=attempts+1 WHERE article_id=(${next})
      RETURNING article_id,owner,attempts`,
      )
      .get(lease, now + 300000, ...args);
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
        true,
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
          "local_only",
          "unsupported_claim",
          "invalid_review",
          ...(beta
            ? [
                "unsettled",
                "unsupported_anchor",
                "invalid_passage",
                "citation_conflict",
                "provider_setup",
              ]
            : []),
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
    if (this.preparation) {
      const editions = new EssenceEditions(this.db.db);
      const any = this.db.db.prepare(
        "SELECT 1 FROM ai_cache WHERE article_id=? LIMIT 1",
      );
      return [...new Set(ids)].flatMap((id) => {
        if (!any.get(id)) return [];
        const row = editions.get(owner, id);
        const summary = row && editions.saved(owner, row.article);
        return summary ? [{ id, summary }] : [];
      });
    }
    const ready = this.db.db.prepare(
      "SELECT preview FROM essence_jobs WHERE owner=? AND article_id=? AND preview IS NOT NULL",
    );
    return ids.flatMap((id) => {
      const row = ready.get(owner, id);
      const summary: StageSummary | undefined = row
        ? JSON.parse(String(row.preview))
        : this.summaries instanceof Summaries
          ? this.summaries.savedSimulation(owner, id)
          : undefined;
      return summary ? [{ id, summary }] : [];
    });
  }
}
