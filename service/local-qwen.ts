import type { DescriptionInbox } from "./description-inbox.ts";
import type { BackgroundPermit } from "./preparation-meter.ts";
import {
  plan,
  preferences,
  tableExists,
  stopped,
} from "./preparation-store.ts";
import { permittedLocally } from "./essence-edition.ts";
import { randomUUID } from "node:crypto";
import type { Catalog } from "./catalog.ts";
import { depthEvidence, evidenceReasons } from "./depth-evidence.ts";
import { localReading, continuousEssence, type LocalPhase } from "./qwen.ts";
import { checkSummarySource, summaryCacheKey } from "./summaries.ts";
import { FeedError } from "./types.ts";
import { displayableSummary } from "../shared/edition.ts";
import {
  usefulDepth,
  depthExplanation,
  repeatsSummary,
} from "../shared/reading-depth.ts";
import {
  betaEngine,
  qwenEngine,
  qwenEssenceEngine,
  summaryDepths,
  type AISettings,
  type Depth,
  type DepthIntent,
  type StageSummary,
} from "../shared/summary.ts";

const name = (owner: string) => "qwen/" + owner;
const engineFor = (depth: Depth) =>
  depth === "essence" ? qwenEssenceEngine : qwenEngine;

export class LocalQwen {
  readonly routingVersion = qwenEngine;
  private readonly catalog: Catalog;
  private readonly transport?: typeof fetch;
  private readonly pending = new Map<
    string,
    {
      owner: string;
      background: boolean;
      permit?: BackgroundPermit;
      abort: AbortController;
      promise: Promise<StageSummary>;
    }
  >();
  private readonly descriptions?: DescriptionInbox;
  constructor(
    catalog: Catalog,
    transport?: typeof fetch,
    descriptions?: DescriptionInbox,
  ) {
    this.descriptions = descriptions;
    this.catalog = catalog;
    this.transport = transport;
  }
  get availableForBackground() {
    return this.pending.size === 0;
  }
  // Reserve the same single background slot as RSS. Foreground requests,
  // settings changes and service shutdown can interrupt this task too.
  async newsletter(
    owner: string,
    shutdown: AbortSignal,
    work: (
      signal: AbortSignal,
      transport?: typeof fetch,
    ) => Promise<StageSummary>,
  ) {
    if (!this.availableForBackground)
      throw new FeedError("busy", "Local Qwen is busy.");
    const abort = new AbortController(),
      key = randomUUID();
    const signal = AbortSignal.any([
      abort.signal,
      shutdown,
      AbortSignal.timeout(180000),
    ]);
    const promise = Promise.resolve()
      .then(() => work(signal, this.transport))
      .finally(() => {
        this.pending.delete(key);
      });
    this.pending.set(key, { owner, background: true, abort, promise });
    return promise;
  }
  cancel() {
    for (const task of this.pending.values()) task.abort.abort();
  }
  private preference(owner: string) {
    return preferences(this.catalog.db, owner);
  }
  // Local settings never borrow activation, credentials, caps or usage from the paid service.
  settings(owner: string): AISettings {
    return {
      localQwen: true,
      engine: qwenEngine,
      enabled: this.preference(owner).enabled,
      capCents: 0,
      month: "",
      inputTokens: 0,
      outputTokens: 0,
      estimatedMicros: 0,
      reservedMicros: 0,
    };
  }
  configure(
    owner: string,
    enabled: boolean,
    capCents: number,
    approval?: string,
  ) {
    if (approval !== qwenEngine || capCents !== 0)
      throw new FeedError(
        "approval_required",
        "Reopen local Qwen settings before saving.",
        409,
      );
    const db = this.catalog.db;
    this.catalog.transaction(() => {
      const p = this.preference(owner);
      if (!enabled && tableExists(db, "preparation_window"))
        db.prepare("DELETE FROM preparation_window WHERE owner=?").run(owner);
      const after =
        enabled && !p.enabled
          ? Number(
              db.prepare("SELECT coalesce(max(seq),0) n FROM changes").get()!.n,
            )
          : p.after;
      db.prepare("INSERT OR REPLACE INTO settings(name,value) VALUES(?,?)").run(
        name(owner),
        JSON.stringify({
          enabled,
          engine: qwenEngine,
          after,
          generation: randomUUID(),
        }),
      );
    });
    for (const task of this.pending.values())
      if (task.owner === owner) task.abort.abort();
    return this.settings(owner);
  }
  private saved(
    owner: string,
    id: string,
    revision: string,
    depth: Depth,
    includePrevious = false,
  ) {
    const a = this.catalog.article(owner, id);
    const engines = [engineFor(depth), betaEngine];
    if (includePrevious && depth === "essence") engines.push(qwenEngine);
    for (const engine of engines) {
      const key = summaryCacheKey(owner, id, revision, a, depth, engine);
      const row = this.catalog.db
        .prepare("SELECT result FROM ai_cache WHERE key=?")
        .get(key);
      if (!row) continue;
      const s: StageSummary = JSON.parse(String(row.result));
      if (
        s.engine === engine &&
        displayableSummary(s, revision, a.coverage, depth, a.paragraphs.length)
      )
        return s;
    }
  }
  coordinate?: (
    owner: string,
    id: string,
    revision: string,
    depth: Depth,
  ) => Promise<void>;
  hasSaved(owner: string, id: string, revision: string, depth: Depth) {
    return !!this.saved(owner, id, revision, depth);
  }
  inUse(owner: string, id: string, revision: string, depth: Depth) {
    return this.pending.has(
      summaryCacheKey(
        owner,
        id,
        revision,
        this.catalog.article(owner, id),
        depth,
        engineFor(depth),
      ),
    );
  }
  async request(
    owner: string,
    id: string,
    revision: string,
    depth: Depth,
    background = false,
    intent?: DepthIntent,
    permit?: BackgroundPermit,
  ): Promise<StageSummary> {
    const access = this.catalog.depths.guard(owner, depth);
    const description =
      background && permit && depth === "essence"
        ? this.descriptions?.take(owner, id, revision)
        : undefined;
    const current = () => {
      access.check();
      const a = this.catalog.article(owner, id);
      if (description) {
        const p = plan(this.catalog.db, owner);
        if (
          !a.descriptionOnly ||
          a.revision !== revision ||
          a.withdrawn ||
          a.subscriberOnly ||
          a.coverage !== "excerpt" ||
          a.permissions.retain ||
          a.permissions.display ||
          a.paragraphs.length ||
          a.useLimits?.localAI ||
          a.useLimits?.copy ||
          !p.enabled ||
          !p.options.continuous ||
          p.options.paused
        )
          throw new FeedError(
            "ineligible",
            "This feed description is unavailable.",
          );
        return { ...a, paragraphs: description.text };
      }
      checkSummarySource(
        a,
        revision,
        { id: "ollama", location: "local" },
        [],
        Date.now(),
      );
      if (!permittedLocally(a))
        throw new FeedError(
          "ineligible",
          "This edition does not permit local summaries. Read Original.",
          422,
        );
      return a;
    };
    const a = current();
    const pref = this.preference(owner);
    const hit = this.saved(
      owner,
      id,
      revision,
      depth,
      background || !pref.enabled || intent === "cached",
    );
    if (hit) return hit;
    if (intent === "cached")
      throw new FeedError(
        "cache_miss",
        "This depth has no saved reading.",
        404,
      );
    if (!pref.enabled)
      throw new FeedError(
        "disabled",
        "Local generation is paused. Read a saved summary or Original.",
        409,
      );
    const check = depthEvidence(a, depth);
    const recover =
      depth === "essence" && plan(this.catalog.db, owner).options.continuous;
    if (!check.admit && !recover)
      throw new FeedError(
        "insufficient_evidence",
        evidenceReasons[check.reason],
        422,
      );
    const limit = usefulDepth(a.paragraphs);
    if (
      intent !== "detail" &&
      limit !== "understanding" &&
      summaryDepths.indexOf(depth) > summaryDepths.indexOf(limit)
    )
      throw new FeedError("depth_covered", depthExplanation[limit], 422);
    const engine = engineFor(depth);
    const key = summaryCacheKey(owner, id, revision, a, depth, engine);
    const active = this.pending.get(key);
    if (active) {
      // A reader joining the same Essence now depends on this work too.
      if (!background) {
        active.permit?.promote();
        active.background = false;
      }
      return active.promise;
    }
    if (!background) {
      for (const task of this.pending.values())
        if (task.background) task.abort.abort();
    }
    const abort = new AbortController();
    const signal = AbortSignal.any([
      abort.signal,
      AbortSignal.timeout(180000),
      ...(access.signal ? [access.signal] : []),
      ...(permit ? [permit.signal] : []),
    ]);
    const interrupted = () =>
      access.signal?.aborted
        ? access.signal.reason
        : permit?.signal.aborted && permit.signal.reason instanceof FeedError
          ? permit.signal.reason
          : abort.signal.aborted
            ? new FeedError(
                "cancelled",
                "Local generation was interrupted.",
                409,
              )
            : new FeedError(
                "provider_timeout",
                "Local Qwen timed out. Try again or read Original.",
                503,
              );
    const guard = () => {
      if (signal.aborted) throw interrupted();
      const latest = current();
      const p = this.preference(owner);
      if (
        !p.enabled ||
        p.generation !== pref.generation ||
        key !== summaryCacheKey(owner, id, revision, latest, depth, engine)
      )
        throw new FeedError(
          "settings_changed",
          "Local settings changed. Reopen the reading.",
          409,
        );
      permit?.validate();
      if (
        background &&
        !permit &&
        (depth !== "essence" ||
          !this.catalog.db
            .prepare(
              "SELECT 1 FROM essence_jobs j JOIN articles a ON a.id=j.article_id JOIN feeds f ON f.id=a.feed_id JOIN article_origins o ON o.article_id=j.article_id WHERE j.owner=? AND j.article_id=? AND min(j.change_seq,o.fresh_seq)>? AND f.active=1",
            )
            .get(owner, id, p.after))
      )
        throw new FeedError(
          "ineligible",
          "This delivery is outside the local queue.",
          422,
        );
    };
    // Release the queue even if the transport is still draining a reply.
    const cancellation = Promise.withResolvers<never>();
    const cancel = () => cancellation.reject(interrupted());
    signal.addEventListener("abort", cancel, { once: true });
    const generate = async () => {
      if (!description && this.coordinate) {
        await this.coordinate(owner, id, revision, depth);
        guard();
        const delivered = this.saved(owner, id, revision, depth);
        if (delivered) return delivered;
      }
      const session = {
        // A one-use description was authorised for one processing pass.
        correct: !description,
        restate: description?.restate,
        guard,
        transport: this.transport,
        phase: permit ? (name: LocalPhase) => permit.phase(name) : undefined,
        signal,
      };
      return recover
        ? continuousEssence(a, session, check)
        : localReading(a, depth, session);
    };
    const promise = Promise.race([cancellation.promise, generate()])
      .then((draft) =>
        this.catalog.transaction(() => {
          guard();
          const existing = this.saved(owner, id, revision, depth);
          if (existing) return existing;
          const summary: StageSummary = {
            depth,
            revision,
            coverage: a.coverage,
            engine,
            ...draft,
            // Citations were checked against temporary input. Neither the
            // source nor a link to a nonexistent stored passage belongs here.
            ...(description
              ? { descriptionOnly: true as const, evidence: [] }
              : {}),
          };
          for (const earlier of summaryDepths.slice(
            0,
            summaryDepths.indexOf(depth),
          )) {
            const saved = this.saved(owner, id, revision, earlier);
            if (saved && repeatsSummary(summary.paragraphs, saved.paragraphs))
              throw new FeedError(
                "depth_repeats",
                "Read the earlier depth or Original.",
                422,
              );
          }
          this.catalog.db
            // saved() rechecked this exact key in this transaction. A row
            // still occupying it has failed display or evidence validation.
            .prepare("INSERT OR REPLACE INTO ai_cache VALUES(?,?,?,?)")
            .run(key, id, revision, JSON.stringify(summary));
          return summary;
        }),
      )
      .catch((error: unknown) => {
        // Only an actual rejection of the current Essence closes this
        // edition to automatic retries. An explicit request is still allowed.
        if (
          !background &&
          depth === "essence" &&
          error instanceof FeedError &&
          [
            "unsupported_claim",
            "invalid_review",
            "invalid_summary",
            "source_limit",
          ].includes(error.code) &&
          !signal.aborted &&
          this.preference(owner).generation === pref.generation
        ) {
          const latest = this.catalog.article(owner, id);
          if (
            latest.revision === revision &&
            summaryCacheKey(owner, id, revision, latest, depth, engine) === key
          )
            this.catalog.db
              .prepare(
                // A process can restart while an old lease is outstanding.
                // An explicit rejection closes that same edition even then.
                "UPDATE essence_jobs SET due=?,reason=?,lease=NULL,preview=NULL WHERE owner=? AND article_id=?",
              )
              .run(stopped, error.code, owner, id);
        }
        throw error;
      })
      .finally(() => {
        signal.removeEventListener("abort", cancel);
        this.pending.delete(key);
      });
    this.pending.set(key, { owner, background, permit, abort, promise });
    return promise;
  }
}
