import { groundedVersion } from "../service/grounded-summary.ts";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, totalmem, platform } from "node:os";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { Catalog } from "../service/catalog.ts";
import { settings } from "../service/config.ts";
import { privateUses } from "../service/private-policy.ts";
import {
  candidates,
  installedModel,
  networkProvider,
  inputBound,
  groundedInputBound,
  type Candidate,
  type ModelMetrics,
} from "../service/model-providers.ts";
import { localTransport, localRoot } from "../service/ollama.ts";
import {
  Summaries,
  summaryCacheKey,
  type AIOptions,
} from "../service/summaries.ts";
import {
  promptVersion,
  summaryInput,
  simulatedProvider,
} from "../service/summary-provider.ts";
import { digest, FeedError } from "../service/types.ts";
import { loadCorpus, prepareCorpus, type CaseEdition } from "./corpus.ts";
import { score, writeReview, type Mark, type Trial } from "./review.ts";
import type { Depth } from "../shared/summary.ts";

const depths: Depth[] = ["essence", "brief", "understanding"];
const license = "https://creativecommons.org/licenses/by-sa/4.0/";
const owner = "evaluation";
const corpusUrl = "https://evaluation.example.org/approved-corpus";
export function seed(db: Catalog, cases: CaseEdition[]) {
  // A dedicated catalogue has no connection to subscriptions or browser pairing.
  const url = corpusUrl;
  db.subscribe(
    owner,
    {
      url,
      aliases: [url],
      modified: null,
      etag: null,
      freshness: null,
      noStore: false,
      parsed: {
        title: "Licensed comparison corpus",
        ttl: 0,
        license,
        withdrawals: [],
        entries: cases.map((c) => ({
          sourceId: c.hash,
          permissionSource: "entry",
          fingerprint: c.hash,
          title: c.title,
          author: c.host,
          published: null,
          updated: null,
          url: c.url,
          topics: [c.topic],
          discussion: null,
          content: {
            coverage: c.coverage,
            reason: "Frozen evaluation edition.",
            license:
              c.host === "en.wikinews.org"
                ? "https://creativecommons.org/licenses/by/2.5/"
                : license,
            permissions: privateUses(
              true,
              c.host === "en.wikinews.org"
                ? "https://creativecommons.org/licenses/by/2.5/"
                : license,
            ),
            paragraphs: c.paragraphs,
          },
        })),
      },
    },
    Date.now(),
    0,
  );
  db.db.exec(
    "CREATE TABLE IF NOT EXISTS trials (hash TEXT,engine TEXT,depth TEXT,result TEXT NOT NULL,PRIMARY KEY(hash,engine,depth))",
  );
}
export function approvedBudget(
  model: Candidate,
  file: string,
  now = Date.now(),
) {
  const decision = JSON.parse(readFileSync(file, "utf8"));
  if (
    (candidates[model].family === "gemini"
      ? decision.paidGeminiPublicCorpusOnly !== true
      : decision.paidNoTraining !== true) ||
    !Array.isArray(decision.models) ||
    !decision.models.includes(model) ||
    !Number.isFinite(Date.parse(decision.expires)) ||
    Date.parse(decision.expires) <= now ||
    !Number.isSafeInteger(decision.maximumCents) ||
    decision.maximumCents < 1 ||
    decision.maximumCents > 500 ||
    decision.promptVersion !==
      (model === "gpt-5.4-mini" ? groundedVersion : promptVersion)
  )
    throw Error(
      "An unexpired approval for the model, its processing terms and the evaluation ceiling is required.",
    );
  return decision.maximumCents as number;
}
export function estimate(cases: CaseEdition[]) {
  return Object.entries(candidates)
    .filter(([, m]) => m.family !== "ollama")
    .map(([model, rates]) => {
      let expected = 0,
        upper = 0;
      for (const c of cases)
        for (const [i, d] of depths.entries()) {
          const bytes = (
            model === "gpt-5.4-mini" ? groundedInputBound : inputBound
          )(summaryInput(c.paragraphs, d, c.coverage));
          expected += Math.ceil(
            (Math.ceil(bytes / 4) * rates.input +
              [70, 170, 420][i] * rates.output) /
              1000,
          );
          upper += Math.ceil(
            (bytes * rates.input + 1024 * rates.output) / 1000,
          );
        }
      return {
        model,
        requests: cases.length * 3,
        estimatedUSD: expected / 1e6,
        reservationBoundUSD: upper / 1e6,
      };
    });
}
async function localInfo(model: Candidate, unload: boolean) {
  if (unload) {
    const res = await localTransport(localRoot + "/api/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, keep_alive: 0 }),
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok)
      throw Error("Could not unload the model for a cold measurement.");
  }
  const res = await localTransport(localRoot + "/api/ps", {
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw Error("Could not inspect local residency.");
  const ps = await res.json();
  if (unload && ps.models?.some((m: { name: string }) => m.name === model))
    throw Error("The selected model is still loaded.");
  let gpu = "nvidia-smi unavailable";
  try {
    gpu = execFileSync(
      "nvidia-smi",
      ["--query-gpu=name,memory.total,driver_version", "--format=csv,noheader"],
      { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
  } catch {
    /* CPU-only installations also run the benchmark. */
  }
  return {
    os: platform(),
    cpu: cpus()[0]?.model,
    ramBytes: totalmem(),
    gpu,
    resident: ps.models?.map(
      (m: {
        name: string;
        size: number;
        size_vram: number;
        digest: string;
      }) => ({
        name: m.name,
        bytes: m.size,
        vramBytes: m.size_vram,
        digest: m.digest,
      }),
    ),
  };
}
// The synthetic feed is the provenance origin in the isolated evaluation
// catalogue. Confine this documented CC BY 2.5 grant to its reviewed editions.
export function licensedNewsService(
  db: Catalog,
  options: AIOptions,
  cases: CaseEdition[],
  processor: string,
) {
  const hashes = new Set(
    cases
      .filter(
        (c) =>
          c.host === "en.wikinews.org" &&
          c.license === "CC BY 2.5" &&
          c.hash === c.expectedHash,
      )
      .map((c) => c.hash),
  );
  return {
    hashes,
    service: new Summaries(db, {
      ...options,
      publicEvaluationHashes: hashes,
      bases: [
        {
          origin: new URL(corpusUrl).origin,
          processor,
          kind: "permission",
          jurisdiction: "Worldwide",
          evidence:
            "Wikinews edition carries https://creativecommons.org/licenses/by/2.5/ and its selected passages match the reviewed manifest.",
          validThrough: new Date().toISOString().slice(0, 10),
        },
      ],
    }),
  };
}
async function perform(
  db: Catalog,
  dir: string,
  cases: CaseEdition[],
  model: Candidate | "simulation",
) {
  const local = model !== "simulation" && candidates[model].family === "ollama";
  const paid = model !== "simulation" && !local;
  // Check consent before credentials, network probes, or any dispatch.
  const approval = () =>
    paid ? approvedBudget(model as Candidate, join(dir, "approval.json")) : 500;
  const cap = approval();
  let metrics: ModelMetrics = {};
  const publicEvaluationHashes = new Set(cases.map((c) => c.expectedHash));
  const provider =
    model === "simulation"
      ? { ...simulatedProvider(), microUsdPerThousand: { input: 0, output: 0 } }
      : networkProvider(model, {
          allowExternal: paid,
          publicEvaluationHashes,
          digest: local ? await installedModel(model) : undefined,
          onMetrics: (m) => {
            metrics = m;
          },
        });
  if (
    paid &&
    !process.env[
      candidates[model as Candidate].family === "openai"
        ? "OPENAI_API_KEY"
        : "GEMINI_API_KEY"
    ]
  )
    throw Error("Set the selected provider credential on this machine.");
  const options = {
    provider,
    globalCapCents: cap,
    lifetimeBudget: true,
    publicEvaluationHashes,
  };
  const standard = new Summaries(db, options);
  const news = paid
    ? licensedNewsService(db, options, cases, provider.id)
    : undefined;
  const known = db.articles(owner, 100).items;
  let dispatches = 0;
  const coldDepths = new Set<Depth>();
  for (const c of cases) {
    const reviewedNews = news?.hashes.has(c.hash);
    const service = reviewedNews ? news!.service : standard;
    const article = known.find((a) => a.sourceId === c.hash);
    if (
      !article ||
      digest(JSON.stringify(db.article(owner, article.id).paragraphs)) !==
        c.hash
    )
      throw Error("Private catalogue edition mismatch.");
    for (const depth of depths) {
      const prior = db.db
        .prepare(
          "SELECT result FROM trials WHERE hash=? AND engine=? AND depth=?",
        )
        .get(c.hash, service.engine, depth);
      const previous: Trial | undefined = prior
        ? JSON.parse(String(prior.result))
        : undefined;
      const key = summaryCacheKey(
        owner,
        article.id,
        article.revision,
        article,
        depth,
        service.engine,
      );
      if (
        previous &&
        !(
          reviewedNews &&
          previous.outcome === "ineligible" &&
          !db.db.prepare("SELECT 1 FROM ai_usage WHERE key=?").get(key)
        )
      )
        continue;
      if (approval() !== cap)
        throw Error("Approval changed. Restart the evaluation.");
      const hit = !!db.db
        .prepare("SELECT 1 FROM ai_cache WHERE key=?")
        .get(key);
      const cold = local && !hit && !coldDepths.has(depth);
      if (cold) {
        writeFileSync(
          join(dir, "hardware-before-" + model.replace(":", "-") + ".json"),
          JSON.stringify(await localInfo(model as Candidate, true)),
          { mode: 0o600 },
        );
        coldDepths.add(depth);
      }
      const start = performance.now();
      metrics = {};
      const t: Trial = {
        anonymous: previous?.anonymous ?? randomUUID(),
        model,
        engine: service.engine,
        hash: c.hash,
        depth,
        outcome: "ok",
        paragraphs: [],
        evidence: [],
        inputTokens: null,
        outputTokens: null,
        micros: null,
        elapsedMs: 0,
        cacheMs: null,
        phase: hit
          ? "resumed-cache"
          : cold
            ? "cold"
            : dispatches
              ? "warm"
              : "first",
      };
      try {
        const result = await service.request(
          owner,
          article.id,
          article.revision,
          depth,
        );
        t.elapsedMs = performance.now() - start;
        t.paragraphs = result.paragraphs;
        t.evidence = result.evidence;
        const cached = performance.now();
        await service.request(owner, article.id, article.revision, depth);
        t.cacheMs = performance.now() - cached;
      } catch (err) {
        if (
          !(err instanceof FeedError) ||
          [
            "budget",
            "unsettled",
            "disabled",
            "cooldown",
            "provider_failure",
            "provider_timeout",
            "invalid_usage",
          ].includes(err.code)
        )
          throw err;
        t.outcome = err.code;
        t.elapsedMs = performance.now() - start;
      }
      if (!hit) dispatches++;
      Object.assign(t, metrics);
      const usage = db.db
        .prepare(
          "SELECT input_tokens,output_tokens,micros FROM ai_usage WHERE key=? AND state='settled' ORDER BY id DESC LIMIT 1",
        )
        .get(key);
      if (usage) {
        t.inputTokens = Number(usage.input_tokens);
        t.outputTokens = Number(usage.output_tokens);
        t.micros = Number(usage.micros);
      }
      db.db
        .prepare(
          "INSERT INTO trials VALUES(?,?,?,?) ON CONFLICT(hash,engine,depth) DO UPDATE SET result=excluded.result WHERE json_extract(trials.result,'$.outcome')='ineligible'",
        )
        .run(c.hash, service.engine, depth, JSON.stringify(t));
      if (local && dispatches === 1)
        writeFileSync(
          join(dir, "hardware-loaded-" + model.replace(":", "-") + ".json"),
          JSON.stringify(await localInfo(model as Candidate, false)),
          { mode: 0o600 },
        );
    }
  }
}
function summary(trials: Trial[]) {
  const ms = (v: number[]) => {
    const sorted = v.sort((a, b) => a - b);
    return sorted.length
      ? {
          p50: +sorted[Math.ceil(sorted.length * 0.5) - 1].toFixed(2),
          p95: +sorted[Math.ceil(sorted.length * 0.95) - 1].toFixed(2),
        }
      : null;
  };
  return [...new Set(trials.map((t) => t.engine))].flatMap((engine) =>
    depths.map((depth) => {
      const rows = trials.filter(
        (t) => t.engine === engine && t.depth === depth,
      );
      return {
        engine,
        depth,
        success: rows.filter((t) => t.outcome === "ok").length,
        refusals: rows.filter((t) => t.outcome === "insufficient_evidence")
          .length,
        otherFailures: rows.filter(
          (t) => !["ok", "insufficient_evidence"].includes(t.outcome),
        ).length,
        inputTokens: rows.reduce((n, t) => n + (t.inputTokens ?? 0), 0),
        outputTokens: rows.reduce((n, t) => n + (t.outputTokens ?? 0), 0),
        estimatedUSD: rows.reduce((n, t) => n + (t.micros ?? 0), 0) / 1e6,
        coldOllamaMs: ms(
          rows.filter((t) => t.phase === "cold").map((t) => t.elapsedMs),
        ),
        firstMs: ms(
          rows.filter((t) => t.phase === "first").map((t) => t.elapsedMs),
        ),
        warmMs: ms(
          rows.filter((t) => t.phase === "warm").map((t) => t.elapsedMs),
        ),
        cachedMs: ms(
          rows.flatMap((t) => (t.cacheMs === null ? [] : [t.cacheMs])),
        ),
      };
    }),
  );
}
async function main() {
  const [action = "estimate", arg] = process.argv.slice(2);
  const dir = join(settings().directory, "evaluation");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (action === "prepare") {
    await prepareCorpus(dir);
    console.log("Verified 24 source editions in", dir);
    return;
  }
  const cases = loadCorpus(dir);
  if (action === "estimate") {
    console.table(estimate(cases));
    return;
  }
  const db = new Catalog(join(dir, "trials.sqlite"));
  try {
    seed(db, cases);
    if (action === "run") {
      if (arg !== "simulation" && !Object.hasOwn(candidates, arg))
        throw Error("Choose a supported candidate.");
      await perform(db, dir, cases, arg as Candidate | "simulation");
    } else if (action !== "report" && action !== "score")
      throw Error("Use prepare, estimate, run MODEL, report or score.");
    const trials = db.db
      .prepare("SELECT result FROM trials")
      .all()
      .map((row) => JSON.parse(String(row.result)) as Trial);
    // Never mix simulator outputs with a blind review of real candidates.
    const real = trials.filter((t) => t.model !== "simulation"),
      compare = real.length ? real : trials;
    writeReview(dir, cases, compare);
    writeFileSync(
      join(dir, "measurements.json"),
      JSON.stringify(summary(trials), null, 2),
      { mode: 0o600 },
    );
    writeFileSync(
      join(dir, "trial-metrics.json"),
      JSON.stringify(
        trials.map((t) => ({
          revision: cases.find((c) => c.hash === t.hash)?.revision,
          model: t.model,
          servedModel: t.servedModel ?? t.model,
          depth: t.depth,
          outcome: t.outcome,
          phase: t.phase,
          elapsedMs: t.elapsedMs,
          loadMs: t.loadMs,
          cacheMs: t.cacheMs,
          inputTokens: t.inputTokens,
          outputTokens: t.outputTokens,
          estimatedMicros: t.micros,
        })),
        null,
        2,
      ),
      { mode: 0o600 },
    );
    if (action === "score") {
      const marks: Record<string, Mark> = JSON.parse(
        readFileSync(join(dir, "scorecard.json"), "utf8"),
      );
      for (const t of compare) {
        const m = marks[t.anonymous];
        score(m);
        const partial =
          cases.find((c) => c.hash === t.hash)?.coverage !== "complete";
        if (
          (t.outcome === "insufficient_evidence") !==
            (m.refusal !== "inapplicable") ||
          (partial && t.outcome === "ok") !== (m.partial !== "inapplicable")
        )
          throw Error(
            "Review refusal and partial-source accuracy for every applicable response.",
          );
      }
      const results = [...new Set(compare.map((t) => t.engine))].map(
        (engine) => {
          const rows = compare.filter((t) => t.engine === engine);
          const grade = rows.map((t) => score(marks[t.anonymous]));
          const supported = rows.filter(
            (t) => marks[t.anonymous].refusal !== "justified",
          );
          const accepted = supported.filter(
            (t) =>
              t.outcome === "ok" &&
              marks[t.anonymous].accepted &&
              marks[t.anonymous].partial !== "overstated" &&
              score(marks[t.anonymous]).qualified,
          );
          const acceptance = supported.length
            ? accepted.length / supported.length
            : 0;
          return {
            engine,
            evaluated: rows.length,
            acceptedSupportedFraction: acceptance,
            passesQualityGate:
              rows.length === 72 &&
              acceptance >= 0.9 &&
              grade.every((s) => s.qualified) &&
              rows.every((t) => t.outcome !== "invalid_summary") &&
              rows.every((t) => marks[t.anonymous].partial !== "overstated"),
            weightedMean:
              grade.reduce((sum, s) => sum + s.points, 0) / grade.length,
            invalidOrInvented: grade.filter((s) => !s.qualified).length,
            unsupportedRefusals: rows.filter(
              (t) => marks[t.anonymous].refusal === "unjustified",
            ).length,
            overstatedExcerpts: rows.filter(
              (t) => marks[t.anonymous].partial === "overstated",
            ).length,
            requiresOwnerReview: true,
          };
        },
      );
      console.table(results);
    }
    console.log("Private reports in", dir);
  } finally {
    db.close();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : "Evaluation failed.");
    process.exitCode = 1;
  });
