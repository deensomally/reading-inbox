import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  renameSync,
  realpathSync,
} from "node:fs";
import { dirname, join, relative, sep, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { digest } from "../../service/types.ts";
import { localRoot, localTransport } from "../../service/ollama.ts";
import {
  runPair,
  preflight,
  shuffle,
  type Fixture,
  type Row,
} from "./study.ts";
import { packet, report, sources } from "./report.ts";
import { isDeepStrictEqual } from "node:util";

export const studyLimitMs = 30 * 60 * 1000;
export const version = "essence-study-1";
const read = (file: string) =>
  JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
const write = (file: string, value: unknown) =>
  writeFileSync(file, JSON.stringify(value, null, 2) + "\n", {
    flag: "wx",
    mode: 0o600,
    flush: true,
  });
const sourceRoot = fileURLToPath(new URL("../../", import.meta.url));

function outsideProject(dir: string) {
  const path = relative(realpathSync(sourceRoot), realpathSync(dir));
  if (!isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep))
    throw Error("Use a private study folder outside the source tree.");
}

export function check(cases: Fixture[]) {
  const { eligible, insufficiency, ...mix } = preflight(cases);
  return {
    version,
    seal: digest(JSON.stringify(cases)),
    protocol: digest(
      [
        "study",
        "comparison",
        "report",
        "runner",
        "../../service/qwen",
        "../../service/summary-provider",
        "../../shared/depth-evidence",
        "../../service/grounded-summary",
      ]
        .map((name) =>
          readFileSync(
            new URL(name + ".ts", import.meta.url),
            "utf8",
          ).replaceAll("\r\n", "\n"),
        )
        .join("\n"),
    ),
    eligible: eligible.length,
    insufficiency,
    ...mix,
    // 3 release + 4 candidate + 4 matched controls + at most 3 shadow calls.
    maxChatCalls: 14 * eligible.length,
    studyLimitMs,
  };
}

export async function run(
  cases: Fixture[],
  dir: string,
  transport = localTransport,
) {
  const { eligible } = preflight(cases);
  const manifest = check(cases);
  const parent = dirname(dir);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  outsideProject(parent);
  // Exclusive reservation precedes any call. An interrupted or concurrent
  // command never restarts the same trial or replaces existing evidence.
  mkdirSync(dir, { mode: 0o700 });
  outsideProject(dir);
  write(join(dir, "manifest.json"), manifest);
  const timeLimit = AbortSignal.timeout(studyLimitMs);
  const guard = () => timeLimit.throwIfAborted();
  let calls = 0;
  const bounded: typeof fetch = async (url, init) => {
    guard();
    if (
      String(url) === localRoot + "/api/chat" &&
      ++calls > manifest.maxChatCalls
    )
      throw Error("Trial limit reached");
    return transport(url, init);
  };
  const order = shuffle(eligible);
  for (const [n, i] of order.entries()) {
    guard();
    const row = await runPair(cases[i], i, n % 2 === 0, {
      guard,
      signal: timeLimit,
      transport: bounded,
    });
    // Publish a pair only once both arms and controls have finished.
    const part = join(dir, "pending.json");
    write(part, { row, checksum: digest(JSON.stringify([manifest, row])) });
    renameSync(part, join(dir, "pair-" + i + ".json"));
  }
  return { completed: order.length, chatCalls: calls };
}

export function assess(
  cases: Fixture[],
  dir: string,
  command: "blind" | "report",
) {
  outsideProject(dir);
  const manifest = check(cases);
  if (
    JSON.stringify(read(join(dir, "manifest.json"))) !==
    JSON.stringify(manifest)
  )
    throw Error("Trial version mismatch");
  const { eligible } = preflight(cases);
  const rows: Row[] = [];
  for (const index of eligible) {
    const file = join(dir, "pair-" + index + ".json");
    if (!existsSync(file)) continue;
    const { row, checksum } = read(file);
    if (
      row.index !== index ||
      checksum !== digest(JSON.stringify([manifest, row]))
    )
      throw Error("Unmatched pair");
    rows.push(row);
  }
  if (
    !rows.length ||
    rows.length !== readdirSync(dir).filter((s) => s.startsWith("pair-")).length
  )
    throw Error("No consistent comparison");
  const progress = {
    complete: rows.length === eligible.length,
    completed: rows.length,
    planned: eligible.length,
  };
  const file = join(
    dir,
    progress.complete ? "blind.json" : "blind-partial-" + rows.length + ".json",
  );
  if (command === "blind") {
    write(file, packet(cases, rows));
    return progress;
  }
  const ratings = read(file);
  for (const item of ratings) {
    const { caseNumber, readings, ...source } = item;
    if (
      !Array.isArray(readings) ||
      !isDeepStrictEqual(source, sources(cases[caseNumber - 1]))
    )
      throw Error("Blinded source changed");
  }
  const result = report(rows, ratings);
  return {
    version,
    ...progress,
    insufficient: manifest.insufficiency.length,
    ...result,
  };
}
