import {
  betaEngine,
  betaPolicy,
  summaryDepths,
  type AISettings,
  type Depth,
  type DepthIntent,
  type StageSummary,
} from "../shared/summary.ts";
import {
  usefulDepth,
  depthExplanation,
  repeatsSummary,
} from "../shared/reading-depth.ts";
import { displayableSummary } from "../shared/edition.ts";
import { Catalog } from "./catalog.ts";
import { checkSummarySource, summaryCacheKey } from "./summaries.ts";
import { depthEvidence, evidenceReasons } from "./depth-evidence.ts";
import {
  prepareClaimReview,
  assessClaims,
  type Draft,
} from "./claim-review.ts";
import {
  decodeGrounded,
  InvalidSummary,
  repairInstruction,
  type Diagnostic,
} from "./grounded-summary.ts";
import { summaryInput, type SummaryInput } from "./summary-provider.ts";
import {
  draftEnvelope,
  reviewEnvelope,
  dispatchTerra,
  RejectedBeforeInference,
  IncompleteDispatch,
  UnverifiedReceipt,
  foregroundBounds,
  type TerraReply,
} from "./terra.ts";
import { retainedReview } from "./retained-review.ts";
import {
  checkBudget,
  reserveUsage,
  settleUsage,
  usageMonth,
} from "./ai-ledger.ts";
import {
  beginDiagnostic,
  recordResponse,
  recordOutcome,
  validateDraft,
  draftRejection,
} from "./beta-diagnostics.ts";
import type { ProcessingBasis } from "./config.ts";
import { FeedError } from "./types.ts";

export interface BetaOptions {
  bases?: ProcessingBasis[];
  now?: () => number;
  key?: () => string | undefined;
  transport?: typeof fetch;
}
type Phase = "generate" | "repair" | "review";
interface Work {
  phase: "repair" | "review" | "blocked";
  detail: string;
}
const processor = { id: "openai", location: "external" } as const;
function failure(code: string) {
  const messages: Record<string, string> = {
    disabled:
      "Paid AI is off. You can enable the personal beta in AI summary settings.",
    depth_repeats:
      "The draft repeated a shallower summary. Read the earlier depth or Original.",
    insufficient_evidence: "The available text does not support this depth.",
    invalid_summary:
      "The generated text or its supporting quotations did not pass the source checks.",
    unsupported_anchor:
      "A quotation did not match its cited publisher passage.",
    invalid_passage: "The draft referenced a passage outside this edition.",
    citation_conflict:
      "The draft and its supporting passage references disagreed.",
    unsupported_claim:
      "The source review identified an unsupported claim or a material problem with the draft.",
    invalid_review:
      "The source review did not return a usable claim-by-claim assessment.",
    unsettled:
      "An earlier dispatch has no usable result. Its billing record is retained and it will not be repeated automatically.",
    settings_changed:
      "Paid AI settings changed during this request. Reopen the depth to continue.",
    provider_setup:
      "OpenAI declined this configuration. Check the service key and model access, then save the settings to retry.",
    key_missing:
      "Set OPENAI_API_KEY on the feed service and restart it to use the beta.",
  };
  return new FeedError(
    code,
    messages[code] ?? "This depth could not be generated.",
    409,
  );
}

export class PrivateBeta {
  readonly routingVersion = betaEngine;
  private readonly catalog: Catalog;
  private readonly options: BetaOptions;
  private readonly now: () => number;
  private readonly maxCap: number;
  private readonly key: () => string | undefined;
  private readonly pending = new Map<string, Promise<StageSummary>>();
  private readers = 0;
  private resumeAt = 0;
  private setupRejected = false;
  constructor(catalog: Catalog, options: BetaOptions) {
    this.catalog = catalog;
    this.options = options;
    this.now = options.now ?? Date.now;
    this.key = options.key ?? (() => process.env.OPENAI_API_KEY);
    const limit = Number(process.env.READING_BOX_AI_CAP_CENTS ?? 500);
    if (!Number.isSafeInteger(limit) || limit < 0)
      throw Error("Invalid installation cap.");
    this.maxCap = Math.min(limit, 500);
  }
  get foregroundActive() {
    return this.readers > 0;
  }
  get availableForBackground() {
    return (
      !this.setupRejected &&
      !!this.key() &&
      this.now() >= this.resumeAt &&
      !this.foregroundActive
    );
  }
  private preference(owner: string) {
    const row = this.catalog.db
      .prepare("SELECT * FROM beta_preferences WHERE owner=?")
      .get(owner);
    const legacyLimit =
      row?.cap_cents ??
      this.catalog.db
        .prepare("SELECT cap_cents FROM ai_preferences WHERE owner=?")
        .get(owner)?.cap_cents;
    return {
      enabled: row?.enabled === 1 && row.policy === betaPolicy,
      cap: Math.min(this.maxCap, Number(legacyLimit ?? 500)),
      generation: Number(row?.generation ?? 0),
      after: Number(row?.after_seq ?? 0),
    };
  }
  settings(owner: string): AISettings {
    const db = this.catalog.db,
      pref = this.preference(owner),
      month = usageMonth(this.now());
    const billed = db
      .prepare(
        `SELECT sum(input_tokens) input,sum(output_tokens) output,
      sum(CASE WHEN state='settled' THEN micros ELSE 0 END) cost,
      sum(CASE WHEN state='reserved' THEN micros ELSE 0 END) held
      FROM ai_usage u JOIN ai_receipts r ON r.usage_id=u.id
      WHERE owner=? AND r.location='external' AND (month=? OR state='reserved')`,
      )
      .get(owner, month)!;
    const counts = db
      .prepare(
        `SELECT
      count(*) FILTER (WHERE min(j.change_seq,o.fresh_seq)<=$cutoff AND json_extract(j.preview,'$.engine') IS NOT $engine) historical,
      count(*) FILTER (WHERE min(j.change_seq,o.fresh_seq)>$cutoff AND j.reason IS NULL AND j.preview IS NULL) pending,
      count(*) FILTER (WHERE min(j.change_seq,o.fresh_seq)>$cutoff AND j.reason='budget' AND j.preview IS NULL) budget,
      count(*) FILTER (WHERE min(j.change_seq,o.fresh_seq)>$cutoff AND j.reason IS NOT NULL AND j.reason!='budget' AND j.preview IS NULL) unavailable
      FROM essence_jobs j JOIN article_origins o ON o.article_id=j.article_id JOIN articles a ON a.id=j.article_id JOIN feeds f ON f.id=a.feed_id
      WHERE j.owner=$owner AND f.active=1`,
      )
      .get({
        $cutoff: pref.enabled ? pref.after : Number.MAX_SAFE_INTEGER,
        $engine: betaEngine,
        $owner: owner,
      })!;
    return {
      enabled: pref.enabled,
      capCents: pref.cap,
      engine: betaEngine,
      month,
      inputTokens: Number(billed.input),
      outputTokens: Number(billed.output),
      estimatedMicros: Number(billed.cost),
      reservedMicros: Number(billed.held),
      beta: {
        keyPresent: !!this.key(),
        maxCapCents: this.maxCap,
        historical: Number(counts.historical),
        pending: Number(counts.pending),
        budgetDeferred: Number(counts.budget),
        unavailable: Number(counts.unavailable),
      },
    };
  }
  configure(
    owner: string,
    enabled: boolean,
    capCents: number,
    approval?: string,
  ) {
    if (
      !Number.isSafeInteger(capCents) ||
      capCents < 0 ||
      capCents > this.maxCap
    )
      throw new FeedError(
        "invalid_cap",
        "Choose a monthly cap between $0 and $" +
          (this.maxCap / 100).toFixed(2) +
          ".",
        400,
      );
    if (enabled && approval !== betaPolicy)
      throw new FeedError(
        "approval_required",
        "Review the personal beta terms before enabling paid requests.",
        409,
      );
    if (enabled && !this.key()) throw failure("key_missing");
    const db = this.catalog.db;
    this.catalog.transaction(() => {
      const pref = this.preference(owner);
      const after =
        enabled && !pref.enabled
          ? Number(
              db.prepare("SELECT coalesce(max(seq),0) n FROM changes").get()!.n,
            )
          : pref.after;
      db.prepare(
        `INSERT OR REPLACE INTO beta_preferences(owner,enabled,cap_cents,after_seq,policy,generation)
        VALUES(?,?,?,?,?,?)`,
      ).run(
        owner,
        Number(enabled),
        capCents,
        after,
        betaPolicy,
        pref.generation + 1,
      );
      db.prepare(
        "UPDATE essence_jobs SET due=0,reason=NULL WHERE owner=? AND reason IN ('budget','disabled','settings_changed','key_missing','provider_rejected','provider_setup')",
      ).run(owner);
    });
    this.setupRejected = false;
    return this.settings(owner);
  }
  request(
    owner: string,
    id: string,
    revision: string,
    depth: Depth,
    background = false,
    intent?: DepthIntent,
  ): Promise<StageSummary> {
    this.catalog.depths.check(owner, depth);
    const a = this.catalog.article(owner, id);
    // Check local reading permission before even returning a cached result.
    checkSummarySource(
      a,
      revision,
      { ...processor, location: "local" },
      [],
      this.now(),
    );
    const key = summaryCacheKey(owner, id, revision, a, depth, betaEngine);
    const hit = this.catalog.db
      .prepare("SELECT result FROM ai_cache WHERE key=?")
      .get(key);
    if (hit) {
      const s: StageSummary = JSON.parse(String(hit.result));
      if (
        !displayableSummary(s, revision, a.coverage, depth, a.paragraphs.length)
      )
        throw failure("invalid_summary");
      return Promise.resolve(s);
    }
    const pref = this.preference(owner);
    if (!pref.enabled || intent === "cached") {
      const old = this.catalog.db
        .prepare(
          "SELECT result FROM ai_cache WHERE article_id=? AND revision=? AND json_extract(result,'$.depth')=? ORDER BY rowid DESC",
        )
        .all(id, revision, depth);
      for (const row of old) {
        const saved: StageSummary = JSON.parse(String(row.result));
        if (
          displayableSummary(
            saved,
            revision,
            a.coverage,
            depth,
            a.paragraphs.length,
          )
        )
          return Promise.resolve(saved);
      }
      if (intent === "cached")
        throw new FeedError(
          "cache_miss",
          "There is no saved summary for this edition and depth.",
          404,
        );
      throw failure("disabled");
    }
    const active = this.pending.get(key);
    if (active) return active;
    checkSummarySource(
      a,
      revision,
      processor,
      this.options.bases ?? [],
      this.now(),
      true,
    );
    const evidence = depthEvidence(a, depth);
    if (!evidence.admit)
      throw new FeedError(
        "insufficient_evidence",
        evidenceReasons[evidence.reason],
        422,
      );
    if (depth !== "essence" && intent !== "detail") {
      const limit = usefulDepth(a.paragraphs);
      if (
        limit !== "understanding" &&
        summaryDepths.indexOf(depth) > summaryDepths.indexOf(limit)
      )
        throw new FeedError("depth_covered", depthExplanation[limit], 422);
    }
    if (!background) this.readers++;
    const work = this.generate(
      owner,
      id,
      revision,
      depth,
      key,
      pref.generation,
    ).finally(() => {
      this.pending.delete(key);
      if (!background) this.readers--;
    });
    this.pending.set(key, work);
    return work;
  }
  // Local CLI only. No route, queue, durable enable flag or resumable retry.
  foregroundPlan(owner: string, id: string, revision: string, held: number) {
    const pref = this.preference(owner);
    if (pref.enabled || pref.cap !== 25 || this.maxCap !== 25)
      throw Error("Pause generation and set both limits to 25 cents.");
    const a = this.catalog.article(owner, id),
      depth = "understanding";
    checkSummarySource(
      a,
      revision,
      processor,
      this.options.bases ?? [],
      this.now(),
      true,
    );
    if (!depthEvidence(a, depth).admit) throw failure("insufficient_evidence");
    const key = summaryCacheKey(owner, id, revision, a, depth, betaEngine);
    const original = this.catalog.db
      .prepare(
        "SELECT 1 FROM ai_usage WHERE id=? AND owner=? AND key=? AND state='reserved'",
      )
      .get(held, owner, key + "/generate");
    if (!original)
      throw Error(
        "The named reservation does not match this edition and depth.",
      );
    const attemptKey = key + "/diagnostic-once/" + held;
    if (
      this.catalog.db
        .prepare("SELECT 1 FROM ai_usage WHERE key=?")
        .get(attemptKey + "/generate")
    )
      throw Error("This single-use attempt was already consumed.");
    if (this.catalog.db.prepare("SELECT 1 FROM ai_cache WHERE key=?").get(key))
      throw Error("Understanding is already cached.");
    const input = {
      ...summaryInput(a.paragraphs, depth, a.coverage),
      personalBeta: true,
    };
    const { generate, repair, review, maximum } = foregroundBounds(input);
    const settings = this.settings(owner);
    if (
      settings.estimatedMicros + settings.reservedMicros + maximum >
      pref.cap * 10000
    )
      throw failure("budget");
    return {
      article: id,
      title: a.title,
      revision,
      depth,
      held,
      key,
      attemptKey,
      generate,
      repair,
      review,
      maximum,
      maximumCalls: 3,
      generation: pref.generation,
    };
  }
  async runForeground(
    owner: string,
    id: string,
    revision: string,
    held: number,
    approvedMicros: number,
  ) {
    const plan = this.foregroundPlan(owner, id, revision, held);
    if (plan.maximum !== approvedMicros)
      throw Error("The spending bound differs from the approved plan.");
    return this.generate(
      owner,
      id,
      revision,
      "understanding",
      plan.key,
      plan.generation,
      plan,
    );
  }
  private recovery(owner: string, generation: number, held: number) {
    return retainedReview(
      this.catalog,
      owner,
      generation,
      held,
      this.options.bases ?? [],
      this.now(),
      this.maxCap,
    );
  }
  private pendingReview(owner: string, generation: number, held: number) {
    const step = this.recovery(owner, generation, held);
    // Even a released or reconciled review permanently consumes the attempt.
    if (
      this.catalog.db
        .prepare("SELECT 1 FROM ai_usage WHERE key IN (?,?)")
        .get(step.reservation.key, step.attempt + "/repair")
    )
      throw Error("The retained attempt was already consumed.");
    checkBudget(this.catalog, step.reservation);
    return step;
  }
  reviewPlan(owner: string, generation: number, held: number) {
    return this.catalog.transaction(
      () => this.pendingReview(owner, generation, held).plan,
    );
  }
  // CLI only. No queue, generation loop, repair fallback or retry.
  async reviewRetained(
    owner: string,
    generation: number,
    held: number,
    fingerprint: string,
  ) {
    const c = this.catalog;
    const access = c.depths.guard(owner, "understanding");
    const step = c.transaction(() => {
      const pending = this.pendingReview(owner, generation, held);
      if (pending.plan.fingerprint !== fingerprint)
        throw Error("The approved review plan changed.");
      const credential = this.key();
      if (!credential) throw failure("key_missing");
      const usage = reserveUsage(c, pending.reservation);
      beginDiagnostic(
        c,
        usage,
        pending.plan.article,
        pending.plan.revision,
        "review",
        pending.input,
        pending.packet.wire,
        pending.review,
        pending.recovery,
      );
      // Capacity eviction must never remove the original to make room for its review.
      if (
        !c.db
          .prepare("SELECT 1 FROM beta_diagnostics WHERE usage_id=?")
          .get(generation)
      )
        throw Error("No room to retain both private diagnostics.");
      return { ...pending, usage, credential, phase: "review" as const };
    });
    const { article, revision } = step.plan;
    const reply = await this.dispatch(
      step,
      () =>
        checkSummarySource(
          c.article(owner, article),
          revision,
          processor,
          this.options.bases ?? [],
          this.now(),
          true,
        ),
      access.signal,
    );
    access.check();
    return c.transaction(() => {
      const current = this.recovery(owner, generation, held);
      if (current.plan.fingerprint !== fingerprint)
        throw Error("Review inputs changed during dispatch.");
      const verdict = reply.diagnostic
        ? "invalid"
        : assessClaims(current.review, step.review.binding, reply.value);
      recordOutcome(c, step.usage, {
        status: "source_review",
        reason: verdict,
      });
      if (verdict === "supported" || verdict === "uncertain") {
        const summary = {
          ...current.summary,
          ...(verdict === "uncertain" && { advisory: true }),
        };
        c.db
          .prepare("INSERT INTO ai_cache VALUES(?,?,?,?)")
          .run(current.key, article, revision, JSON.stringify(summary));
      }
      return {
        usage: Number(step.usage),
        verdict,
        micros: reply.receipt.micros,
      };
    });
  }
  // Both paths persist the receipt and raw response before assessing any claim.
  private async dispatch(
    step: {
      usage: number | bigint;
      packet: ReturnType<typeof reviewEnvelope>;
      credential: string;
      phase: Phase;
      input: SummaryInput;
    },
    source: () => void,
    stop?: AbortSignal,
  ) {
    const db = this.catalog.db,
      depth = step.input.depth;
    let reply: TerraReply;
    try {
      reply = await dispatchTerra(
        step.packet,
        step.credential,
        this.options.transport ?? fetch,
        stop,
      );
    } catch (error) {
      if (error instanceof IncompleteDispatch) {
        db.prepare("INSERT INTO ai_validations VALUES(?,?,?,?,?,NULL)").run(
          step.usage,
          error.diagnostic,
          depth,
          step.phase,
          step.input.passages.length,
        );
        recordOutcome(this.catalog, step.usage, {
          status: "no_final_response",
          reason: error.diagnostic,
        });
      }
      if (error instanceof UnverifiedReceipt) {
        this.catalog.transaction(() => {
          source();
          recordResponse(this.catalog, step.usage, {
            final: error.final,
            reported: error.reported,
          });
          recordOutcome(this.catalog, step.usage, {
            status: "unverified_receipt",
            reason: error.code,
          });
        });
      }
      if (error instanceof RejectedBeforeInference) {
        this.catalog.transaction(() => {
          recordOutcome(this.catalog, step.usage, {
            status: "not_dispatched",
            reason: error.code,
          });
          db.prepare(
            "UPDATE ai_usage SET state='released',micros=0 WHERE id=?",
          ).run(step.usage);
        });
        if (error.code === "provider_setup") this.setupRejected = true;
        else this.resumeAt = error.retryAt!;
      }
      throw error;
    }
    // Commit the receipt even when the draft is unusable, consent changed,
    // or the source was withdrawn in flight. Never return a partial draft.
    this.catalog.transaction(() =>
      settleUsage(this.catalog, step.usage, reply.receipt),
    );
    // First commit the exact final output independently of its validation.
    this.catalog.transaction(() => {
      source();
      recordResponse(this.catalog, step.usage, {
        final: reply.final,
        receipt: reply.receipt,
        metering: reply.metering,
        diagnostic: reply.diagnostic,
      });
    });
    return reply;
  }
  private async generate(
    owner: string,
    id: string,
    revision: string,
    depth: Depth,
    key: string,
    generation: number,
    once?: ReturnType<PrivateBeta["foregroundPlan"]>,
  ): Promise<StageSummary> {
    const db = this.catalog.db;
    const access = this.catalog.depths.guard(owner, depth);
    const source = () => {
      const a = this.catalog.article(owner, id);
      checkSummarySource(
        a,
        revision,
        processor,
        this.options.bases ?? [],
        this.now(),
        true,
      );
      return a;
    };
    let foregroundWork: Work | undefined;
    const remember = (phase: Work["phase"], detail: string) => {
      if (once) {
        foregroundWork = { phase, detail };
        return;
      }
      db.prepare(
        "INSERT OR REPLACE INTO beta_work(key,article_id,revision,phase,detail) VALUES(?,?,?,?,?)",
      ).run(key, id, revision, phase, detail);
    };
    // Exactly one generation, one optional format-only repair, and one review.
    for (;;) {
      const step = this.catalog.transaction(() => {
        access.check();
        const a = source(),
          pref = this.preference(owner),
          credential = this.key();
        if (once ? pref.enabled : !pref.enabled) throw failure("disabled");
        if (pref.generation !== generation) throw failure("settings_changed");
        if (!credential) throw failure("key_missing");
        if (this.setupRejected) throw failure("provider_setup");
        if (this.resumeAt > this.now())
          throw new FeedError(
            "cooldown",
            "Waiting for the provider to accept requests again.",
            429,
            this.resumeAt,
          );
        const cached = db
          .prepare("SELECT result FROM ai_cache WHERE key=?")
          .get(key);
        if (cached)
          return {
            kind: "cached" as const,
            summary: JSON.parse(String(cached.result)) as StageSummary,
          };
        const row = once
          ? foregroundWork
          : (db
              .prepare("SELECT phase,detail FROM beta_work WHERE key=?")
              .get(key) as Work | undefined);
        if (row?.phase === "blocked") throw failure(row.detail);
        const phase: Phase = row?.phase ?? "generate";
        const input: SummaryInput = {
          ...summaryInput(a.paragraphs, depth, a.coverage),
          personalBeta: true,
        };
        if (row?.phase === "repair") input.repair = row.detail as Diagnostic;
        const draft: Draft | undefined =
          row?.phase === "review" ? JSON.parse(row.detail) : undefined;
        const review = draft && prepareClaimReview(a, depth, draft, true);
        if (draft && !review) throw failure("invalid_summary");
        const packet = review ? reviewEnvelope(review) : draftEnvelope(input);
        if (once) {
          if (phase === "generate")
            this.foregroundPlan(owner, id, revision, once.held);
          if (packet.maximum > once[phase]) throw failure("budget");
        }
        const callKey = (once?.attemptKey ?? key) + "/" + phase;
        if (
          db
            .prepare("SELECT 1 FROM ai_usage WHERE key=? AND state!='released'")
            .get(callKey)
        )
          throw failure("unsettled");
        const usage = reserveUsage(this.catalog, {
          owner,
          key: callKey,
          engine: betaEngine + "/" + phase,
          location: "external",
          now: this.now(),
          maximum: packet.maximum,
          installationCap: this.maxCap,
          personalCap: pref.cap,
          paidBeta: true,
        });
        beginDiagnostic(
          this.catalog,
          usage,
          id,
          revision,
          phase,
          input,
          packet.wire,
          review,
        );
        return {
          kind: "dispatch" as const,
          usage,
          packet,
          phase,
          input,
          draft,
          review,
          credential,
        };
      });
      if (step.kind === "cached") return step.summary;
      const reply = await this.dispatch(step, source, access.signal);
      access.check();
      const outcome = this.catalog.transaction(() => {
        let a: ReturnType<typeof source>;
        try {
          a = source();
        } catch (e) {
          if (!once) db.prepare("DELETE FROM beta_work WHERE key=?").run(key);
          return { error: e };
        }
        if (step.review && step.draft) {
          const current = prepareClaimReview(a, depth, step.draft, true);
          const verdict =
            current && assessClaims(current, step.review.binding, reply.value);
          recordOutcome(this.catalog, step.usage, {
            status: "source_review",
            reason: reply.diagnostic ? "invalid" : (verdict ?? "invalid"),
          });
          if (
            reply.diagnostic ||
            !verdict ||
            verdict === "invalid" ||
            verdict === "unsupported"
          ) {
            const code =
              verdict === "unsupported"
                ? "unsupported_claim"
                : "invalid_review";
            remember("blocked", code);
            return { error: failure(code) };
          }
          const summary: StageSummary = {
            depth,
            revision,
            coverage: a.coverage,
            engine: betaEngine,
            paragraphs: step.draft.paragraphs,
            evidence: step.draft.evidence,
            ...(verdict === "uncertain" && { advisory: true }),
          };
          db.prepare("INSERT OR REPLACE INTO ai_cache VALUES(?,?,?,?)").run(
            key,
            id,
            revision,
            JSON.stringify(summary),
          );
          if (!once) db.prepare("DELETE FROM beta_work WHERE key=?").run(key);
          if (depth === "essence")
            db.prepare(
              "UPDATE essence_jobs SET preview=?,reason=NULL,lease=NULL WHERE owner=? AND article_id=?",
            ).run(JSON.stringify(summary), owner, id);
          return { summary };
        }
        let result;
        try {
          result = validateDraft(step.input, reply.value, reply.diagnostic);
        } catch (e) {
          const rejection = draftRejection(e);
          recordOutcome(this.catalog, step.usage, rejection);
          const reason = rejection.reason!;
          db.prepare("INSERT INTO ai_validations VALUES(?,?,?,?,?,?)").run(
            step.usage,
            reason,
            depth,
            step.phase,
            step.input.passages.length,
            decodeGrounded(reply.value).paragraphs.length,
          );
          if (step.phase === "generate" && repairInstruction(reason)) {
            remember("repair", reason);
            return {};
          }
          const code =
            e instanceof InvalidSummary
              ? [
                  "unsupported_anchor",
                  "invalid_passage",
                  "citation_conflict",
                ].includes(reason)
                ? reason
                : "invalid_summary"
              : "insufficient_evidence";
          remember("blocked", code);
          return { error: failure(code) };
        }
        for (const shallower of summaryDepths.slice(
          0,
          summaryDepths.indexOf(depth),
        )) {
          const previous = db
            .prepare("SELECT result FROM ai_cache WHERE key=?")
            .get(
              summaryCacheKey(owner, id, revision, a, shallower, betaEngine),
            );
          if (!previous) continue;
          const saved: StageSummary = JSON.parse(String(previous.result));
          if (
            displayableSummary(
              saved,
              revision,
              a.coverage,
              shallower,
              a.paragraphs.length,
            ) &&
            repeatsSummary(result.paragraphs, saved.paragraphs)
          ) {
            recordOutcome(this.catalog, step.usage, {
              status: "depth_repeats",
              earlier: saved.paragraphs,
            });
            remember("blocked", "depth_repeats");
            return { error: failure("depth_repeats") };
          }
        }
        recordOutcome(this.catalog, step.usage, {
          status: "mechanically_valid",
        });
        remember(
          "review",
          JSON.stringify({
            paragraphs: result.paragraphs,
            evidence: result.evidence,
            anchors: result.anchors,
          }),
        );
        return {};
      });
      if ("error" in outcome) throw outcome.error;
      if (outcome.summary) return outcome.summary;
    }
  }
}
