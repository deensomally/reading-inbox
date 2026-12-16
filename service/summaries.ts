import { reserveUsage, settleUsage, usageMonth } from "./ai-ledger.ts";
import {
  groundedVersion,
  InvalidSummary,
  repairInstruction,
  type Diagnostic,
} from "./grounded-summary.ts";
import type { ProcessingBasis } from "./config.ts";
import { Catalog } from "./catalog.ts";
import {
  depthEvidence,
  evidenceReasons,
  evidenceVersion,
} from "./depth-evidence.ts";
import { displayableSummary, readableEdition } from "../shared/edition.ts";
import { digest, FeedError } from "./types.ts";
import {
  NotDispatched,
  promptVersion,
  simulatedProvider,
  summaryInput,
  validateOutput,
  type SummaryProvider,
  type ProviderOutput,
} from "./summary-provider.ts";
import type {
  AISettings,
  Depth,
  StageSummary,
  Coverage,
} from "../shared/summary.ts";

export interface AIOptions {
  provider?: SummaryProvider;
  external?: SummaryProvider;
  externalFor?: string[];
  bases?: ProcessingBasis[];
  now?: () => number;
  timeoutMs?: number;
  globalCapCents?: number;
  lifetimeBudget?: boolean;
  publicEvaluationHashes?: ReadonlySet<string>;
}
const defaultCap = 500;

const blocked = (code: string, message: string, status = 409) =>
  new FeedError(code, message, status);

export function summaryCacheKey(
  owner: string,
  id: string,
  revision: string,
  article: { coverage: string; permissions: unknown },
  depth: Depth,
  engine: string,
) {
  return digest(
    JSON.stringify([
      owner,
      id,
      revision,
      article.coverage,
      article.permissions,
      depth,
      engine,
    ]),
  );
}

export function checkSummarySource(
  a: ReturnType<Catalog["article"]>,
  revision: string,
  processor: Pick<SummaryProvider, "id" | "location">,
  bases: ProcessingBasis[],
  now: number,
  privateBeta = false,
) {
  if (a.revision !== revision)
    throw blocked(
      "edition_changed",
      "The publisher edition changed. Check for deliveries and reopen this depth.",
    );
  // A feed can link to a third-party article. Scope any additional basis
  // to the publisher that actually supplied this text.
  const origin =
    a.provenance === "publisher-page" && a.pageUrl
      ? new URL(a.pageUrl).origin
      : a.inferenceOrigin;
  const documented =
    a.permissions.externalReviewable === true &&
    bases.some(
      (r) =>
        r.origin === origin &&
        r.processor === processor.id &&
        r.validThrough >= new Date(now).toISOString().slice(0, 10),
    );
  if (
    !readableEdition(a) ||
    !a.permissions.display ||
    !a.permissions.retain ||
    !a.paragraphs?.length ||
    !a.permissions.summarise
  )
    throw blocked(
      "ineligible",
      "This edition has no permitted text for this processor. Read Original for the publisher’s available edition.",
      422,
    );
  if (
    processor.location === "external" &&
    !a.permissions.externalAI &&
    !documented
  )
    throw blocked(
      privateBeta ? "local_only" : "ineligible",
      "The publisher text can be read here, but this edition lacks permission for this external processor. Read Original.",
      422,
    );
}

export class Summaries {
  private bases: ProcessingBasis[];
  private provider: SummaryProvider;
  private pending = new Map<string, Promise<StageSummary>>();
  private now: () => number;
  readonly engine: string;
  private globalCap: number;
  private lifetimeBudget: boolean;
  private publicEvaluationHashes?: ReadonlySet<string>;
  private timeoutMs: number;
  private resumeAt = 0;
  private catalog: Catalog;
  private external?: Summaries;
  private externalFor?: Set<string>;
  get routingVersion() {
    return [
      this.engine,
      this.external?.engine,
      this.externalFor
        ? JSON.stringify([...this.externalFor].sort())
        : undefined,
    ]
      .filter(Boolean)
      .join("+");
  }
  constructor(catalog: Catalog, opts: AIOptions = {}) {
    this.catalog = catalog;
    this.publicEvaluationHashes = opts.publicEvaluationHashes;
    this.bases = opts.bases ?? [];
    this.provider =
      opts.provider ??
      simulatedProvider(process.env.READING_BOX_SIMULATED_MODEL);
    if (opts.external) {
      if (
        this.provider.location !== "local" ||
        opts.external.location !== "external"
      )
        throw Error("Invalid hybrid provider arrangement.");
      if (opts.externalFor !== undefined) {
        if (
          !Array.isArray(opts.externalFor) ||
          opts.externalFor.some(
            (entry) =>
              typeof entry !== "string" ||
              !/^(complete|excerpt|unverified)\/(essence|brief|understanding)$/.test(
                entry,
              ),
          )
        )
          throw Error("Invalid external model preference.");
        this.externalFor = new Set(opts.externalFor);
      }
      this.external = new Summaries(catalog, {
        ...opts,
        provider: opts.external,
        external: undefined,
      });
    }
    this.lifetimeBudget = opts.lifetimeBudget ?? false;
    this.now = opts.now ?? Date.now;
    this.timeoutMs =
      opts.timeoutMs ?? (this.provider.id === "simulation" ? 8000 : 180000);
    this.globalCap =
      opts.globalCapCents ??
      Number(process.env.READING_BOX_AI_CAP_CENTS ?? defaultCap);
    if (
      !Number.isSafeInteger(this.globalCap) ||
      this.globalCap < 0 ||
      this.globalCap > 1000000
    )
      throw Error("Invalid installation AI cap in cents.");
    if (
      this.provider.trainsOnInput !== false &&
      !(
        opts.publicEvaluationHashes?.size &&
        this.provider.trainsOnInput === "policy-enforcement"
      )
    )
      throw Error("The processor must exclude the library from training.");
    const { maxOutputTokens, microUsdPerThousand } = this.provider;
    if (
      !Number.isSafeInteger(maxOutputTokens) ||
      maxOutputTokens < 1 ||
      maxOutputTokens > 32000 ||
      [microUsdPerThousand.input, microUsdPerThousand.output].some(
        (rate) => !Number.isSafeInteger(rate) || rate < 0 || rate > 100000000,
      )
    )
      throw Error("Invalid provider token limit or price schedule.");
    this.engine = [
      this.provider.id,
      this.provider.model,
      this.provider.version ?? promptVersion,
      evidenceVersion,
    ].join("/");
  }
  private price(input: number, output: number) {
    const rates = this.provider.microUsdPerThousand;
    return Math.ceil((input * rates.input + output * rates.output) / 1000);
  }
  private preference(owner: string) {
    const row = this.catalog.db
      .prepare(
        "SELECT enabled,cap_cents,generation FROM ai_preferences WHERE owner=?",
      )
      .get(owner);
    return {
      enabled: row ? !!row.enabled : true,
      capCents: Math.min(Number(row?.cap_cents ?? defaultCap), this.globalCap),
      generation: Number(row?.generation ?? 0),
    };
  }
  settings(owner: string): AISettings {
    const { enabled, capCents } = this.preference(owner);
    const month = usageMonth(this.now());
    const r = this.catalog.db
      .prepare(
        "SELECT sum(input_tokens) input,sum(output_tokens) output,sum(CASE WHEN state='settled' THEN micros ELSE 0 END) estimated,sum(CASE WHEN state='reserved' THEN micros ELSE 0 END) reserved FROM ai_usage WHERE owner=? AND month=?",
      )
      .get(owner, month)!;
    return {
      enabled,
      capCents,
      engine: this.engine,
      month,
      inputTokens: Number(r.input),
      outputTokens: Number(r.output),
      estimatedMicros: Number(r.estimated),
      reservedMicros: Number(r.reserved),
    };
  }
  configure(owner: string, enabled: boolean, capCents: number) {
    if (
      typeof enabled !== "boolean" ||
      !Number.isInteger(capCents) ||
      capCents < 0 ||
      capCents > this.globalCap
    )
      throw blocked(
        "invalid_cap",
        "The monthly limit must be within the installation limit of $" +
          (this.globalCap / 100).toFixed(2) +
          ".",
        400,
      );
    this.catalog.db
      .prepare(
        "INSERT INTO ai_preferences VALUES(?,?,?,1) ON CONFLICT(owner) DO UPDATE SET enabled=excluded.enabled, cap_cents=excluded.cap_cents,generation=generation+1",
      )
      .run(owner, Number(enabled), capCents);
    this.catalog.db
      .prepare(
        "UPDATE essence_jobs SET due=0 WHERE owner=? AND reason IN ('budget','disabled','settings_changed')",
      )
      .run(owner);
    return this.settings(owner);
  }
  private source(owner: string, id: string, revision: string) {
    const a = this.catalog.article(owner, id);
    if (
      this.publicEvaluationHashes &&
      (owner !== "evaluation" ||
        !this.publicEvaluationHashes.has(digest(JSON.stringify(a.paragraphs))))
    )
      throw blocked(
        "ineligible",
        "This processor is confined to verified public evaluation editions.",
        422,
      );
    checkSummarySource(a, revision, this.provider, this.bases, this.now());
    return a;
  }
  // Earlier simulated readers saved on-demand Essences before there was
  // a delivery queue. Never rely on historical regeneration to surface a
  // permitted result, or promote a simulation to a personal reading.
  savedSimulation(owner: string, id: string): StageSummary | undefined {
    if (this.provider.id !== "simulation") return;
    const rows = this.catalog.db
      .prepare(
        `SELECT c.key,c.revision,c.result FROM ai_cache c
      JOIN essence_jobs j ON j.article_id=c.article_id
      WHERE j.owner=? AND c.article_id=? AND json_extract(c.result,'$.depth')='essence'
      ORDER BY c.rowid DESC`,
      )
      .all(owner, id);
    for (const row of rows) {
      const s: StageSummary = JSON.parse(String(row.result));
      if (
        s.engine !== this.engine &&
        s.engine !== "simulation/" + this.provider.model + "/source-passages-v2"
      )
        continue;
      const revision = String(row.revision);
      try {
        const a = this.source(owner, id, revision);
        if (
          row.key ===
            summaryCacheKey(owner, id, revision, a, "essence", s.engine) &&
          displayableSummary(
            s,
            revision,
            a.coverage,
            "essence",
            a.paragraphs.length,
          )
        )
          return s;
      } catch (error) {
        if (!(error instanceof FeedError)) throw error;
      }
    }
  }
  request(
    owner: string,
    id: string,
    revision: string,
    depth: Depth,
  ): Promise<StageSummary> {
    this.catalog.depths.check(owner, depth);
    if (
      this.external &&
      (!this.externalFor ||
        this.externalFor.has(
          this.catalog.article(owner, id).coverage + "/" + depth,
        ))
    ) {
      try {
        return this.external.request(owner, id, revision, depth);
      } catch (error) {
        if (!(error instanceof FeedError && error.code === "ineligible"))
          throw error;
      }
    }
    const a = this.source(owner, id, revision);
    if (this.provider.requiresIndependentReview && !this.publicEvaluationHashes)
      return Promise.reject(
        blocked(
          "verification_unavailable",
          "A verified operating model has not been approved. Original is available.",
          409,
        ),
      );
    const evidence = depthEvidence(a, depth);
    if (!evidence.admit)
      return Promise.reject(
        blocked("insufficient_evidence", evidenceReasons[evidence.reason], 422),
      );
    const key = summaryCacheKey(owner, id, revision, a, depth, this.engine);
    const hit = this.catalog.db
      .prepare("SELECT result FROM ai_cache WHERE key=?")
      .get(key);
    if (hit) {
      const saved: StageSummary = JSON.parse(String(hit.result));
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
      throw blocked(
        "invalid_summary",
        "The cached summary does not match the current edition.",
        422,
      );
    }
    const active = this.pending.get(key);
    if (active) return active;
    const work = this.generate(owner, id, revision, depth, key).finally(() =>
      this.pending.delete(key),
    );
    this.pending.set(key, work);
    return work;
  }
  private reserve(
    owner: string,
    key: string,
    input: ReturnType<typeof summaryInput>,
    epoch: number,
  ) {
    const db = this.catalog.db;
    return this.catalog.transaction(() => {
      db.prepare(
        "UPDATE ai_usage SET state='released',micros=0 WHERE key=? AND state='reserved' AND id IN (SELECT usage_id FROM ai_receipts WHERE location='local' AND started<?)",
      ).run(key, this.now() - 300000);
      const hit = db
        .prepare("SELECT result FROM ai_cache WHERE key=?")
        .get(key);
      if (hit) return { hit: JSON.parse(String(hit.result)) as StageSummary };
      if (this.now() < this.resumeAt)
        throw new FeedError(
          "cooldown",
          "The provider asked the service to wait.",
          429,
          this.resumeAt,
        );
      const pref = this.preference(owner);
      if (!pref.enabled || pref.generation !== epoch)
        throw blocked(
          "disabled",
          "AI summaries are switched off or their settings changed.",
        );
      if (
        db
          .prepare("SELECT 1 FROM ai_usage WHERE key=? AND state='reserved'")
          .get(key)
      )
        throw blocked(
          "unsettled",
          "An earlier request is still reserved. Read Original while its usage is unresolved.",
        );
      let reason: Diagnostic | undefined;
      if (this.provider.version === groundedVersion) {
        const prior = db
          .prepare(
            "SELECT v.reason FROM ai_usage u LEFT JOIN ai_validations v ON v.usage_id=u.id WHERE u.key=? AND u.state='settled' ORDER BY u.id",
          )
          .all(key);
        if (prior.length) {
          const last = String(prior[prior.length - 1].reason);
          if (prior.length !== 1 || !repairInstruction(last)) {
            if (last === "insufficient_evidence")
              throw blocked(
                last,
                "The source does not support this depth.",
                422,
              );
            throw blocked(
              "invalid_summary",
              "The prior attempt cannot be repaired automatically. Original is available.",
              502,
            );
          }
          reason = last as Diagnostic;
        }
      }
      const request = reason ? { ...input, repair: reason } : input;
      const tokens = this.provider.inputTokens(request);
      if (!Number.isSafeInteger(tokens) || tokens < 1 || tokens > 32000)
        throw blocked(
          "source_limit",
          "The source exceeds the 32,000 input token limit. Read the full Original.",
          422,
        );
      const max = this.price(tokens, this.provider.maxOutputTokens);
      const id = reserveUsage(this.catalog, {
        owner,
        key,
        engine: this.engine,
        location: this.provider.location,
        now: this.now(),
        maximum: max,
        installationCap: this.globalCap,
        personalCap: pref.capCents,
        lifetime: this.lifetimeBudget,
      });
      return { id, request, tokens };
    });
  }
  private async generate(
    owner: string,
    id: string,
    revision: string,
    depth: Depth,
    key: string,
  ): Promise<StageSummary> {
    const pref = this.preference(owner);
    if (!pref.enabled)
      throw blocked(
        "disabled",
        "AI summaries are switched off. Enable them in Manage subscriptions.",
      );
    const a = this.source(owner, id, revision);
    const access = this.catalog.depths.guard(owner, depth);
    const coverage = a.coverage as Coverage;
    const input = summaryInput(a.paragraphs, depth, coverage);
    const max = this.provider.maxOutputTokens;
    for (let attempt = 0; ; attempt++) {
      access.check();
      this.source(owner, id, revision);
      const reservation = this.reserve(owner, key, input, pref.generation);
      if (reservation.hit) {
        if (
          displayableSummary(
            reservation.hit,
            revision,
            coverage,
            depth,
            a.paragraphs.length,
          )
        )
          return reservation.hit;
        throw blocked(
          "invalid_summary",
          "The cached summary does not match the current edition.",
          422,
        );
      }
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let result: ProviderOutput;
      try {
        result = await Promise.race([
          this.provider.generate(
            reservation.request!,
            access.signal
              ? AbortSignal.any([controller.signal, access.signal])
              : controller.signal,
          ),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              controller.abort();
              reject(
                blocked(
                  "provider_timeout",
                  "The provider timed out. Its maximum estimated usage remains reserved.",
                  504,
                ),
              );
            }, this.timeoutMs);
          }),
        ]);
      } catch (err) {
        // Explicit refusals and pre-dispatch failures do not consume provider tokens.
        if (
          err instanceof NotDispatched ||
          (err instanceof FeedError &&
            ["source_limit", "insufficient_evidence"].includes(err.code))
        ) {
          this.catalog.db
            .prepare("UPDATE ai_usage SET state='released',micros=0 WHERE id=?")
            .run(reservation.id!);
          if (err instanceof NotDispatched && err.delayMs > 0) {
            this.resumeAt = Math.max(this.resumeAt, this.now() + err.delayMs);
            throw new FeedError(
              "cooldown",
              "The provider asked the service to wait.",
              429,
              this.resumeAt,
            );
          }
          if (err instanceof NotDispatched && attempt === 0) continue;
          if (err instanceof FeedError && err.code === "source_limit")
            throw blocked(
              "source_limit",
              "The source exceeds this model’s safe input limit.",
              422,
            );
          if (err instanceof FeedError)
            throw blocked(
              "insufficient_evidence",
              "The available text does not support this depth. Try a shorter summary or read Original.",
              422,
            );
        }
        if (err instanceof FeedError && err.code === "provider_timeout")
          throw blocked(
            "provider_timeout",
            "The provider timed out. Its maximum estimated usage remains reserved.",
            504,
          );
        throw blocked(
          "provider_failure",
          "The provider could not complete this depth. Original is available.",
          503,
        );
      } finally {
        clearTimeout(timer);
      }
      if (
        !Number.isSafeInteger(result?.inputTokens) ||
        result.inputTokens < 0 ||
        result.inputTokens > reservation.tokens! ||
        !Number.isSafeInteger(result.outputTokens) ||
        result.outputTokens < 0 ||
        result.outputTokens > max
      )
        throw blocked(
          "invalid_usage",
          "Provider usage could not be verified. Its estimate remains reserved.",
          502,
        );
      const checked = this.catalog.transaction(() => {
        settleUsage(this.catalog, reservation.id!, {
          ...result,
          micros: this.price(result.inputTokens, result.outputTokens),
        });
        try {
          access.check();
          if (result.refused)
            throw blocked(
              "insufficient_evidence",
              "The source does not support this depth.",
              422,
            );
          validateOutput(
            input,
            result,
            this.provider.id === "simulation",
            this.provider.version === groundedVersion,
          );
          this.source(owner, id, revision);
          const current = this.preference(owner);
          if (!current.enabled || current.generation !== pref.generation)
            throw blocked(
              "settings_changed",
              "Summary settings changed while preparing this depth.",
            );
        } catch (error) {
          if (this.provider.version === groundedVersion) {
            const code =
              error instanceof InvalidSummary
                ? error.reason
                : error instanceof FeedError
                  ? error.code
                  : "unknown";
            this.catalog.db
              .prepare(
                "INSERT INTO ai_validations(usage_id,reason,depth,phase,passage_count,paragraph_count) VALUES(?,?,?,?,?,?)",
              )
              .run(
                reservation.id!,
                code,
                depth,
                reservation.request?.repair ? "repair" : "first",
                input.passages.length,
                Array.isArray(result.paragraphs)
                  ? result.paragraphs.length
                  : null,
              );
          }
          return { error };
        }
        const summary = {
          depth,
          revision,
          coverage,
          engine: this.engine,
          paragraphs: result.paragraphs,
          evidence: result.evidence,
        };
        this.catalog.db
          .prepare("INSERT INTO ai_cache VALUES(?,?,?,?)")
          .run(key, id, revision, JSON.stringify(summary));
        return { summary };
      });
      if ("error" in checked) {
        if (
          this.provider.version === groundedVersion &&
          !reservation.request?.repair &&
          checked.error instanceof InvalidSummary &&
          repairInstruction(checked.error.reason)
        )
          continue;
        throw checked.error;
      }
      return checked.summary;
    }
  }
}
