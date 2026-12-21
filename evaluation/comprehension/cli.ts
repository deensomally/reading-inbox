import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statfsSync,
} from "node:fs";
import { homedir, cpus } from "node:os";
import { get } from "node:http";
import { join, relative, isAbsolute, sep, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import {
  developmentSeal,
  independentSeal,
  hash,
  type Fixture,
  inspect,
  extract,
  requireCheck,
} from "./study.ts";
import {
  instrument,
  profile,
  models,
  api,
  checkPin,
  sample,
  safe,
  peaks,
  type Sample,
  pins,
} from "./device.ts";
import {
  type Journal,
  type Run,
  journal,
  run,
  recipes,
  label,
  recordLost,
  screenControls,
} from "./runner.ts";
import {
  compare,
  combine,
  legacy,
  deal,
  write,
  read,
  seal,
  pool,
  type Marks,
  type History,
} from "./grading.ts";
import { historical, summary, legacyReview, differences } from "./report.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");
const local = process.env.LOCALAPPDATA || join(homedir(), ".local", "share");
const home = join(local, "Reading Box Lab", "comprehension-1");
const protocol = hash(
  [
    "cli",
    "device",
    "grading",
    "runner",
    "report",
    "study",
    "../../shared/depth-evidence",
    "../../shared/edition",
    "../../service/ollama",
    "../../service/qwen",
    "../../service/grounded-summary",
    "../../service/summary-provider",
  ].map((n) =>
    readFileSync(join(here, n + ".ts"), "utf8").replaceAll("\r\n", "\n"),
  ),
);
function storage(phase: string) {
  const folder = join(home, phase);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const path = relative(realpathSync(root), realpathSync(folder));
  requireCheck(
    isAbsolute(path) || path === ".." || path.startsWith(".." + sep),
    "location",
  );
  return folder;
}
function version() {
  return new Promise<string>((resolve, reject) => {
    const req = get(
      {
        hostname: "127.0.0.1",
        port: 11434,
        path: "/api/version",
        agent: false,
        signal: AbortSignal.timeout(5000),
      },
      (r) => {
        let data = "";
        r.on("data", (part) => {
          data += part;
          if (data.length > 1024) r.destroy(Error("version"));
        });
        r.on("error", reject);
        r.on("end", () => {
          try {
            const v = JSON.parse(data).version;
            requireCheck(
              r.statusCode === 200 &&
                typeof v === "string" &&
                /^\d+\.\d+\.\d+([-+.\w]*)?$/.test(v),
            );
            resolve(v);
          } catch {
            reject(Error("version"));
          }
        });
      },
    );
    req.on("error", reject);
  });
}
async function hardware() {
  requireCheck(process.platform === "win32", "windows");
  const signal = AbortSignal.timeout(30000);
  await delay(250);
  const observed = await sample();
  const cpu = cpus();
  let dir = process.env.OLLAMA_MODELS || join(homedir(), ".ollama", "models");
  while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
  const fs = statfsSync(dir);
  return {
    cpu: cpu[0].model,
    logical: cpu.length,
    ollama: await version(),
    modelDiskFreeGiB: Math.floor((fs.bavail * fs.bsize) / 1024 ** 3),
    observed,
    residentCount: (await models(api, "ps", signal)).length,
  };
}
async function probe() {
  const info = await hardware(),
    signal = AbortSignal.timeout(60000);
  const tags = await models(api, "tags", signal);
  const checks: Record<string, unknown> = {};
  for (const id of Object.keys(pins)) {
    const pin = profile(id);
    if (!tags.some((m) => m.name === pin.name)) {
      checks[id] = "absent";
      continue;
    }
    try {
      checks[id] = {
        digest: pin.digest,
        ...(await checkPin(api, pin, signal)),
      };
    } catch {
      checks[id] = "incompatible-or-unverified";
    }
  }
  return { ...info, checks };
}

function paired(
  db: Journal,
  phase: string,
  cases: Fixture[],
  history: History | undefined,
  cmd: string,
  arg?: string,
) {
  const runs = db.get<{ runs: Run[] }>("result")?.runs;
  requireCheck(history || runs, "unfinished");
  const items = history ? history.items : pool(runs!);
  const describe = (m: Marks) =>
    history
      ? { arms: historical(history, m), reviews: legacyReview(history, m) }
      : {
          recipes: runs!.map((r) => summary(r, m, cases)),
          paired: differences(runs!, m),
        };
  if (cmd === "blind") {
    if (history) db.freeze("marks-a", history.marks);
    else deal(db, storage(phase), "a", items, cases);
    return {
      cardsPerAssessor: deal(db, storage(phase), "b", items, cases),
      firstPreserved: !!history,
    };
  }
  if (cmd === "seal") {
    requireCheck((arg === "a" && !history) || arg === "b" || arg === "referee");
    return seal(db, storage(phase), arg);
  }
  const a = db.get<Marks>("marks-a"),
    b = db.get<Marks>("marks-b");
  requireCheck(a && b, "missing-assessor");
  const { agreement, disputed } = compare(a, b);
  const comparison = {
    slices: db.get("slices"),
    agreement,
    drafts: items.length,
    disputed: Object.keys(disputed).length,
    first: describe(a),
    second: describe(b),
  };
  if (cmd === "compare") {
    db.freeze("comparison", comparison);
    if (comparison.disputed)
      deal(db, storage(phase), "referee", items, cases, disputed);
    return comparison;
  }
  requireCheck(cmd === "final" && db.get("comparison"), "compare-first");
  const m = combine(a, b, db.get<Marks>("marks-referee") ?? {});
  const report = describe(m);
  db.freeze("final", report);
  return {
    protocol,
    phase,
    seal: hash(cases),
    disputed: comparison.disputed,
    slices: comparison.slices,
    report,
  };
}
function authorizeHoldout(recipe: string) {
  const db = journal(storage("dev"));
  try {
    const final = db.get<{ recipes: ReturnType<typeof summary>[] }>(
      "final",
    )?.recipes;
    requireCheck(
      db.get("protocol") === protocol &&
        final?.some((f) => f.name === recipe && f.eligibleForHoldout),
      "unqualified",
    );
    db.freeze("nomination", { recipe, report: hash(final) });
  } finally {
    db.close();
  }
}
async function main() {
  const [cmd, phase, ...args] = process.argv.slice(2);
  if (cmd === "hardware" && !phase) return probe();
  const dev: Fixture[] = read(join(here, "development.json"));
  requireCheck(hash(dev) === developmentSeal, "fiction");
  if (cmd === "passages" && !phase) {
    const lines = dev.flatMap((a) => {
      const p = extract(a);
      return p && a.sound
        ? [
            {
              label: "Verbatim publisher passage",
              title: a.title,
              author: a.author,
              publication: a.publication,
              coverage: a.coverage,
              ...p,
            },
          ]
        : [];
    });
    const file = join(storage("passages"), "passages.json");
    if (existsSync(file))
      requireCheck(hash(read(file)) === hash(lines), "changed");
    else write(file, lines);
    return {
      protocol,
      eligible: inspect(dev).eligible,
      verbatim: lines.length,
      generated: 0,
    };
  }
  if (cmd === "check" && !phase)
    return {
      protocol,
      profiles: pins,
      independentSeal,
      development: inspect(dev),
      controls: screenControls(dev),
    };
  requireCheck(["legacy", "dev", "holdout"].includes(phase));
  const dir = storage(phase);
  const db = journal(dir);
  try {
    db.freeze("protocol", protocol);
    const historicalRun = phase === "legacy";
    if (cmd === "nominate" && phase === "holdout" && args.length === 1) {
      const recipe = label(recipes(args)[0]);
      authorizeHoldout(recipe);
      db.freeze("nomination", recipe);
      return { recipe, independentSeal };
    }
    if (phase === "holdout")
      requireCheck(db.get("nomination"), "nominate-first");
    const cases: Fixture[] =
      phase === "holdout" ? read(join(dir, "sealed.json")) : dev;
    requireCheck(
      hash(cases) === (phase === "holdout" ? independentSeal : developmentSeal),
      "fiction",
    );
    if (cmd === "plan" && !historicalRun) {
      const panel =
        phase === "holdout"
          ? recipes([db.get<string>("nomination")!])
          : recipes(args);
      requireCheck(phase !== "holdout" || !args.length);
      if (db.get("panel")) db.freeze("panel", { cases: hash(cases), panel });
      db.write("proposed", panel, true);
      const stats = inspect(cases);
      const judges = new Set(panel.map((r) => r.judge)).size;
      const generators = new Set(panel.map((r) => r.generator + "." + r.style))
        .size;
      return {
        stats,
        recipes: panel.map(label),
        maximumCalls: stats.eligible * (generators + panel.length + 2 * judges),
      };
    }
    if (cmd === "record-lost" && !historicalRun && !args.length) {
      recordLost(db);
      return { lost: true };
    }
    if (
      cmd === "run" &&
      !historicalRun &&
      args.length === 1 &&
      args[0] === "--fiction-only"
    ) {
      const proposed = db.get<ReturnType<typeof recipes>>("proposed");
      const panel = proposed && recipes(proposed.map(label));
      requireCheck(panel, "plan-first");
      const started = Date.now();
      const h = await hardware();
      requireCheck(h.residentCount === 0, "busy");
      const preflight = AbortSignal.timeout(60000);
      for (const id of new Set(panel.flatMap((r) => [r.generator, r.judge]))) {
        const p = profile(id);
        await checkPin(api, p, preflight);
        safe(h.observed, true, p.sizeMiB);
      }
      const { gpu, driver, totalRAM, totalVRAM } = h.observed;
      db.freeze("hardware", {
        cpu: h.cpu,
        logical: h.logical,
        ollama: h.ollama,
        gpu,
        driver,
        totalRAM,
        totalVRAM,
      });
      const samples: Sample[] = [h.observed];
      const measure = async () => {
        const s = await sample();
        samples.push(s);
        return s;
      };
      let status = "interrupted";
      try {
        const { calls, runs } = await run(
          db,
          cases,
          panel,
          instrument(AbortSignal.timeout(10 * 60000), api, measure),
          12,
        );
        status = "complete";
        return { complete: true, runs: runs.length, callsThisSlice: calls };
      } catch (err) {
        if (
          err instanceof Error &&
          ["temperature", "memory", "slice", "telemetry", "thinking"].includes(
            err.message,
          )
        )
          status = err.message;
        throw err;
      } finally {
        const slices = db.get<unknown[]>("slices") ?? [];
        if (!db.get("comparison"))
          db.write(
            "slices",
            [
              ...slices,
              {
                status,
                wallMs: Date.now() - started,
                pending: !!db.get("dispatch"),
                ...peaks(samples),
              },
            ],
            true,
          );
      }
    }
    requireCheck(
      ["blind", "seal", "compare", "final"].includes(cmd) &&
        args.length === (cmd === "seal" ? 1 : 0),
    );
    let old: History | undefined;
    if (historicalRun) {
      const override = join(dir, "original-graded.json");
      old = legacy(
        join(local, "Reading Box", "essence-study-1"),
        cases,
        existsSync(override) ? override : undefined,
      );
      db.freeze("original", old.receipt);
    }
    return paired(db, phase, cases, old, cmd, args[0]);
  } finally {
    db.close();
  }
}
try {
  console.log(JSON.stringify(await main(), null, 2));
} catch (err) {
  const message = err instanceof Error ? err.message : "";
  const code = [
    "slice",
    "temperature",
    "memory",
    "busy",
    "telemetry",
    "windows",
    "profile",
    "changed",
    "pin",
    "ollama",
    "version",
    "metadata",
    "residency",
    "response",
    "thinking",
    "interrupted",
    "no-interruption",
    "fiction",
    "manifest",
    "pair",
    "drafts",
    "source",
    "cards",
    "grade",
    "missing-assessor",
    "unfinished",
    "compare-first",
    "nominate-first",
    "plan-first",
    "unqualified",
    "integrity",
    "location",
  ].includes(message)
    ? message
    : "stopped";
  if (code === "slice")
    console.log(JSON.stringify({ complete: false, reason: "rest" }));
  else {
    console.error(
      "Private study stopped (" +
        code +
        "). Inspect locally. See docs/COMPREHENSION.md. Do not repeat a pending dispatch.",
    );
    process.exitCode = 1;
  }
}
