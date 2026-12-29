import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { setImmediate as yieldToReader } from "node:timers/promises";
import type { Catalog } from "./catalog.ts";
import { FeedError } from "./types.ts";
import type { LocalQwen } from "./local-qwen.ts";
import { qwenEngine, type StageSummary } from "../shared/summary.ts";
import {
  candidateLimit,
  windowLifetime,
  type Demand,
  type PreparationOptions,
  type PreparedWindow,
} from "../shared/preparation.ts";
import { EssenceEditions, exclusion, otherRoute } from "./essence-edition.ts";
import { ManualBatches } from "./manual.ts";
import { PreparationMeter } from "./preparation-meter.ts";
import {
  attemptLimit,
  installPreparation,
  leaseTime,
  plan,
  preferences,
  scheduled,
  latestInbox,
  remaining,
  stopped,
  used,
} from "./preparation-store.ts";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export function validateDemand(input: Demand) {
  if (
    !input ||
    typeof input.view !== "string" ||
    !uuid.test(input.view) ||
    typeof input.extend !== "boolean" ||
    (input.replace !== undefined && typeof input.replace !== "boolean") ||
    !Array.isArray(input.editions) ||
    input.editions.length > candidateLimit ||
    input.editions.some(
      (e) =>
        !e ||
        typeof e.id !== "string" ||
        !uuid.test(e.id) ||
        typeof e.revision !== "string" ||
        !/^[a-f0-9]{64}$/.test(e.revision),
    )
  )
    throw new FeedError(
      "invalid_demand",
      "Choose a valid reading window.",
      400,
    );
}
const transient = new Set([
  "provider_unavailable",
  "provider_timeout",
  "provider_failure",
  "busy",
  "cancelled",
  "allowance",
  "settings_changed",
]);
// Running out of time is a real attempt. Otherwise an edition taking
// longer than the entire allowance could monopolise every subsequent day.
const neutral = new Set(["busy", "cancelled", "settings_changed"]);

type Job = {
  owner: string;
  id: string;
  seq: number;
  lease: string;
  attempts: number;
  history: boolean;
  latest: boolean;
  continuous: boolean;
  batch?: string;
  minutes: number;
};

// The existing delivery row is the only job for an article. A reading window
// grants a short-lived second way to select that same job, never another copy.
export class Preparation {
  private readonly catalog: Catalog;
  private readonly ai: LocalQwen;
  private readonly now: () => number;
  readonly manual: ManualBatches;
  private running?: {
    owner: string;
    id: string;
    batch?: string;
    meter: PreparationMeter;
  };
  private readonly scans = new Map<string, { owner: string }>();
  private readonly fresh;
  private readonly historical;
  constructor(catalog: Catalog, ai: LocalQwen, now: () => number) {
    this.catalog = catalog;
    this.ai = ai;
    this.now = now;
    const db = catalog.db;
    catalog.transaction(() => installPreparation(db));
    this.manual = new ManualBatches(
      catalog,
      now,
      (owner, id) =>
        this.running?.owner === owner && this.running.id === id
          ? this.running.meter.phaseName
          : "queued",
      (owner, batch) => {
        if (this.running?.owner === owner && this.running.batch === batch)
          this.running.meter.cancel();
      },
    );
    this.fresh = db.prepare(`SELECT j.article_id FROM essence_jobs j
      JOIN articles a ON a.id=j.article_id JOIN feeds f ON f.id=a.feed_id
      JOIN article_origins o ON o.article_id=j.article_id
      WHERE j.owner=? AND min(j.change_seq,o.fresh_seq)>? AND j.preview IS NULL AND j.due<=? AND f.active=1
      ORDER BY a.first_seen DESC,j.priority DESC,j.change_seq DESC LIMIT 1`);
    this.historical = db.prepare(`SELECT j.article_id FROM preparation_window w
      JOIN essence_jobs j ON j.article_id=w.article_id AND j.owner=w.owner AND j.change_seq=w.change_seq
      JOIN articles a ON a.id=j.article_id JOIN feeds f ON f.id=a.feed_id
      WHERE w.owner=? AND w.expires>? AND j.due<=? AND j.preview IS NULL AND f.active=1
      ORDER BY w.expires DESC,w.rank LIMIT 1`);
  }

  hint(owner: string) {
    const now = this.now(),
      db = this.catalog.db;
    const { enabled, options: o } = plan(db, owner);
    return {
      initial: o.initial,
      batch: o.batch,
      active:
        enabled &&
        o.history &&
        !o.paused &&
        scheduled(o, now) &&
        remaining(o, used(db, now)) > 0,
    };
  }

  configure(
    owner: string,
    options: PreparationOptions,
    expected?: PreparationOptions,
  ) {
    const db = this.catalog.db;
    this.catalog.transaction(() => {
      const previous = plan(db, owner);
      if (expected && !isDeepStrictEqual(expected, previous.options))
        throw new FeedError(
          "preparation_changed",
          "Preparation was changed on another reader. Check the updated settings and try again.",
          409,
        );
      // A deliberate switch off skips subsequent deliveries. Pause, on the
      // other hand, keeps the delivery queue and never resets time spent.
      const after =
        options.fresh && !previous.options.fresh
          ? Number(
              db.prepare("SELECT coalesce(max(seq),0) n FROM changes").get()!.n,
            )
          : previous.freshAfter;
      db.prepare(
        "INSERT OR REPLACE INTO preparation_options VALUES(?,?,?)",
      ).run(owner, JSON.stringify(options), after);
      if (
        !options.history ||
        options.initial !== previous.options.initial ||
        options.batch !== previous.options.batch
      )
        db.prepare("DELETE FROM preparation_window WHERE owner=?").run(owner);
    });
    for (const [key, ticket] of this.scans)
      if (ticket.owner === owner) this.scans.delete(key);
    if (this.running?.owner === owner && !this.running.batch)
      this.running.meter.cancel();
  }

  async demand(owner: string, input: Demand): Promise<PreparedWindow> {
    validateDemand(input);
    // Scans yield between groups of candidates. A later selection or
    // cancellation for this view must win even if its scan finishes first.
    const key = JSON.stringify([owner, input.view]),
      ticket = { owner };
    this.scans.set(key, ticket);
    const current = () => this.scans.get(key) === ticket;
    try {
      return await this.select(owner, input, current);
    } finally {
      if (current()) this.scans.delete(key);
    }
  }

  private async select(
    owner: string,
    input: Demand,
    latest: () => boolean,
  ): Promise<PreparedWindow> {
    const before = this.hint(owner);
    const db = this.catalog.db;
    if (!before.active) return { positions: [] };
    const generation = preferences(db, owner).generation;
    const { continuous } = plan(db, owner).options;
    const size = input.extend ? before.batch : before.initial;
    const candidates = new EssenceEditions(db);
    const selected: {
      position: number;
      id: string;
      seq: number;
      cached: boolean;
      reroute: boolean;
    }[] = [];
    const seen = new Set<string>();
    for (const [position, { id, revision }] of input.editions.entries()) {
      if (position && position % 8 === 0) {
        await yieldToReader();
        if (!latest()) return { positions: [] };
      }
      if (seen.has(id)) continue;
      seen.add(id);
      const row = candidates.get(owner, id);
      if (
        !row ||
        !row.active ||
        row.article.revision !== revision ||
        candidates.opened(owner, id)
      )
        continue;
      const cached = !!candidates.saved(owner, row.article);
      const reroute = !cached && otherRoute(row);
      if (
        !cached &&
        ((!reroute && (row.due === stopped || row.attempts >= attemptLimit)) ||
          exclusion(row.article, continuous))
      )
        continue;
      selected.push({ position, id, seq: row.seq, cached, reroute });
      if (selected.length === size) break;
    }
    return this.catalog.transaction(() => {
      const current = this.hint(owner);
      if (
        !latest() ||
        !current.active ||
        generation !== preferences(db, owner).generation ||
        current.initial !== before.initial ||
        current.batch !== before.batch
      )
        return { positions: [] };
      const now = this.now();
      db.prepare("DELETE FROM preparation_window WHERE expires<=?").run(now);
      if (!input.extend || input.replace)
        db.prepare(
          "DELETE FROM preparation_window WHERE owner=? AND view=?",
        ).run(owner, input.view);
      const put = db.prepare(`INSERT OR REPLACE INTO preparation_window
        SELECT owner,?,article_id,change_seq,?,? FROM essence_jobs WHERE owner=? AND article_id=? AND change_seq=?`);
      const clearOtherRoute = db.prepare(`UPDATE essence_jobs
        SET preview=NULL,reason=NULL,attempts=0,due=0
        WHERE owner=? AND article_id=? AND change_seq=? AND lease IS NULL
        AND (reason='local_only' OR (reason IS NULL AND preview IS NOT NULL))`);
      for (const { position, id, seq, cached, reroute } of selected) {
        if (cached) continue;
        if (reroute) {
          const row = candidates.get(owner, id);
          if (!row || row.seq !== seq || candidates.saved(owner, row.article))
            continue;
          clearOtherRoute.run(owner, id, seq);
        }
        put.run(input.view, now + windowLifetime, position, owner, id, seq);
      }
      // One installation-wide horizon per profile, even with several tabs
      // or repeated changes to a query. Retain the nearest, most recent work.
      // Bound tab references independently so two readers of the same
      // publication do not spend two slots per edition or evict each other.
      db.prepare(
        `DELETE FROM preparation_window WHERE owner=? AND view IN (
        SELECT view FROM preparation_window WHERE owner=? GROUP BY view
        ORDER BY max(expires) DESC,max(rowid) DESC LIMIT -1 OFFSET 8
      )`,
      ).run(owner, owner);
      db.prepare(
        `DELETE FROM preparation_window WHERE owner=? AND article_id IN (
        SELECT article_id FROM preparation_window WHERE owner=? GROUP BY article_id
        ORDER BY max(expires) DESC,min(rank),max(rowid) DESC LIMIT -1 OFFSET ?
      )`,
      ).run(owner, owner, current.initial + current.batch);
      return { positions: selected.map((s) => s.position) };
    });
  }

  private newest(owner: string, now: number) {
    const db = this.catalog.db;
    // Reconsider pre-upgrade refusals once per edition. Hold a failed
    // recovery until the source changes. Never take a live lease.
    return db
      .prepare(
        `WITH inbox AS MATERIALIZED (${latestInbox(db)})
      SELECT j.article_id, j.due, j.preview IS NOT NULL AS preview FROM inbox i
      JOIN essence_jobs j ON j.article_id=i.article_id
      LEFT JOIN continuous_failures x ON x.article_id=i.article_id AND x.change_seq=j.change_seq
      WHERE (j.due<=? AND j.preview IS NULL) OR
        (j.lease IS NULL AND x.article_id IS NULL AND
         (j.due=? OR (j.preview IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM ai_cache c WHERE c.article_id=j.article_id
           AND json_extract(c.result,'$.depth')='essence'))))
      ORDER BY i.priority DESC,i.article_id LIMIT 1`,
      )
      .get(owner, now, stopped);
  }

  private claim(): Job | undefined {
    const db = this.catalog.db,
      now = this.now();
    if (db.prepare("SELECT 1 FROM preparation_worker WHERE expires>?").get(now))
      return;
    const profiles = db
      .prepare(
        `SELECT substr(name,6) owner FROM settings WHERE name GLOB 'qwen/*'
      AND json_extract(value,'$.engine')=? AND json_extract(value,'$.enabled')=1`,
      )
      .all(qwenEngine);
    if (!profiles.length) return;
    const spent = used(db, now);
    const plans = profiles
      .map((r) => ({ owner: String(r.owner), ...plan(db, String(r.owner)) }))
      .filter((p) => p.enabled && remaining(p.options, spent) > 0);
    for (const kind of ["manual", "latest", "fresh", "history"] as const)
      for (const { owner, options, freshAfter } of plans) {
        const history = kind === "history",
          latest = kind === "latest";
        if (
          kind !== "manual" &&
          (options.paused ||
            (latest
              ? !options.continuous
              : history
                ? !options.history || !scheduled(options, now)
                : !options.fresh))
        )
          continue;
        const candidate =
          kind === "manual"
            ? this.manual.next(owner, now)
            : latest
              ? this.newest(owner, now)
              : history
                ? this.historical.get(owner, now, now)
                : this.fresh.get(owner, freshAfter, now);
        if (!candidate) continue;
        const id = String(candidate.article_id),
          lease = randomUUID();
        return this.catalog.transaction(() => {
          if (latest && (candidate.due === stopped || candidate.preview)) {
            db.prepare(
              "UPDATE essence_jobs SET due=0,attempts=0,preview=NULL,reason=NULL WHERE owner=? AND article_id=? AND lease IS NULL AND (due=? OR preview IS NOT NULL)",
            ).run(owner, id, stopped);
          }
          const row = db
            .prepare(
              `UPDATE essence_jobs SET lease=?,due=?,attempts=attempts+1
          WHERE owner=? AND article_id=? AND preview IS NULL AND due<=?
          AND NOT EXISTS(SELECT 1 FROM preparation_worker WHERE expires>?)
          RETURNING attempts,change_seq`,
            )
            .get(lease, now + leaseTime, owner, id, now, now);
          if (!row) return;
          db.prepare(
            "INSERT OR REPLACE INTO preparation_worker VALUES(1,?,?,?)",
          ).run(owner, lease, now + leaseTime);
          return {
            owner,
            id,
            seq: Number(row.change_seq),
            lease,
            attempts: Number(row.attempts),
            history,
            latest,
            continuous: !!options.continuous,
            batch: candidate.batch ? String(candidate.batch) : undefined,
            minutes: options.minutes,
          };
        });
      }
  }
  private valid(job: Job) {
    const { owner, id, lease, seq, history } = job;
    const db = this.catalog.db,
      now = this.now();
    const { enabled, options: o, freshAfter } = plan(db, owner);
    if (
      !enabled ||
      o.minutes !== job.minutes ||
      !!o.continuous !== job.continuous ||
      (job.batch
        ? !this.manual.contains(owner, job.batch, id)
        : o.paused ||
          !(job.latest
            ? o.continuous
            : history
              ? o.history && scheduled(o, now)
              : o.fresh && seq > freshAfter))
    )
      return false;
    if (
      history &&
      !db
        .prepare(
          "SELECT 1 FROM preparation_window WHERE owner=? AND article_id=? AND change_seq=? AND expires>?",
        )
        .get(owner, id, seq, now)
    )
      return false;
    return !!db
      .prepare(
        `SELECT 1 FROM essence_jobs j JOIN articles a ON a.id=j.article_id JOIN feeds f ON f.id=a.feed_id
      JOIN preparation_worker w ON w.lease=j.lease AND w.expires>?
      JOIN article_origins o ON o.article_id=j.article_id
      WHERE j.owner=? AND j.article_id=? AND j.change_seq=? AND j.lease=? AND f.active=1 AND (? OR o.fresh_seq>?)`,
      )
      .get(
        now,
        owner,
        id,
        seq,
        lease,
        Number(job.latest || history || !!job.batch),
        freshAfter,
      );
  }

  async work() {
    if (!this.ai.availableForBackground) return;
    // Also enforce the persisted role for manual ticks and recovery tools.
    const installed = this.catalog.db
      .prepare("SELECT value FROM settings WHERE name='hybrid-installation'")
      .get();
    if (installed && JSON.parse(String(installed.value)).role === "laptop")
      return;
    const job = this.claim();
    if (!job) return;
    const { owner, id, lease, attempts } = job;
    const db = this.catalog.db,
      options = plan(db, owner).options;
    const meter = new PreparationMeter(
      db,
      owner,
      this.now,
      options.continuous ? Infinity : options.minutes,
      () => this.valid(job),
    );
    this.running = { owner, id, batch: job.batch, meter };
    let code = "accepted",
      summary: StageSummary | undefined;
    try {
      const editions = new EssenceEditions(db);
      if (!job.continuous && attempts > attemptLimit)
        throw new FeedError("retry_limit", "Background retries exhausted.");
      if (job.history && editions.opened(owner, id))
        throw new FeedError("already_opened", "Already opened.");
      const { revision } = this.catalog.article(owner, id);
      summary = await this.ai.request(
        owner,
        id,
        revision,
        "essence",
        true,
        undefined,
        meter,
      );
    } catch (error) {
      code = error instanceof FeedError ? error.code : "provider_failure";
    } finally {
      this.running = undefined;
      this.catalog.transaction(() => {
        // A retired worker must not bill, refund, or publish a sample for
        // time while the computer slept or a new worker owned the lease.
        const owns = !!db
          .prepare(
            "SELECT 1 FROM preparation_worker WHERE lease=? AND expires>?",
          )
          .get(lease, this.now());
        meter.finish(code, owns);
        if (!owns) return;
        db.prepare("DELETE FROM preparation_worker WHERE lease=?").run(lease);
        const release = neutral.has(code) || code === "already_opened";
        const retry =
          release ||
          (transient.has(code) &&
            (attempts < attemptLimit || job.continuous)) ||
          (job.continuous && code === "provider_setup");
        const due = summary
          ? 0
          : retry
            ? this.now() +
              (code === "busy"
                ? 191000
                : Math.min(3600000, 30000 * 2 ** Math.min(attempts - 1, 7)))
            : stopped;
        const settled = db
          .prepare(
            `UPDATE essence_jobs SET lease=NULL,due=?,reason=?,attempts=attempts-?,preview=?
          WHERE article_id=? AND lease=?`,
          )
          .run(
            due,
            summary ? null : code,
            Number(release),
            summary ? JSON.stringify(summary) : null,
            id,
            lease,
          );
        if (settled.changes && job.continuous && !summary && !retry)
          db.prepare(
            "INSERT OR REPLACE INTO continuous_failures VALUES(?,?)",
          ).run(id, job.seq);
        if (settled.changes && (summary || !retry || code === "already_opened"))
          db.prepare(
            "DELETE FROM preparation_window WHERE article_id=? AND change_seq=?",
          ).run(id, job.seq);
      });
    }
  }
}
