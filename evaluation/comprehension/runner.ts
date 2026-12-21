import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import {
  type Answer,
  type Infer,
  type Profile,
  type Prompt,
  type Stat,
  profile,
} from "./device.ts";
import {
  type Draft,
  type Fixture,
  type Style,
  type Point,
  decode,
  hash,
  review,
  generation,
  vote,
  requireCheck,
  screening,
  mechanical,
  extract,
} from "./study.ts";

export interface Recipe {
  generator: Profile;
  style: Style;
  judge: Profile;
}
export function recipes(labels: string[]) {
  requireCheck(
    labels.length > 0 &&
      labels.length <= 12 &&
      new Set(labels).size === labels.length,
  );
  return labels.map((label) => {
    const [generator, style, judge, ...extra] = label.split(".");
    requireCheck(
      !extra.length &&
        ["direct", "plan", "pair"].includes(style) &&
        generator &&
        judge,
    );
    profile(generator);
    profile(judge);
    return { generator, style, judge } as Recipe;
  });
}
export const label = (r: Recipe) => [r.generator, r.style, r.judge].join(".");
export type Result = { gate: string; draft?: Draft; stat?: Stat };
export type Row = {
  index: number;
  passage?: Draft;
  generated: Result;
  decision?: Result;
  controls: { sound: Result; fault: Result };
};
export type Run = { name: string; rows: Row[] };
export type Panel = { runs: Run[]; calls: number };

// A second SQLite handle holds an OS-released lock for the session. The
// journal commits the dispatch marker before handing control to Ollama.
export function journal(
  dir: string,
  connect = (file: string) => new DatabaseSync(file),
) {
  const lock = new DatabaseSync(join(dir, "exclusive.sqlite"));
  let db: DatabaseSync;
  try {
    lock.exec("BEGIN EXCLUSIVE");
    db = connect(join(dir, "study.sqlite"));
    db.exec(
      "PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS progress (id TEXT PRIMARY KEY, payload TEXT NOT NULL, checksum TEXT NOT NULL)",
    );
  } catch (err) {
    lock.close();
    throw err;
  }
  function get<T>(id: string): T | undefined {
    const r = db
      .prepare("SELECT payload,checksum FROM progress WHERE id=?")
      .get(id);
    if (!r) return;
    requireCheck(
      typeof r.payload === "string" && r.checksum === hash([id, r.payload]),
      "integrity",
    );
    return JSON.parse(r.payload) as T;
  }
  function write(id: string, result: unknown, replace = false) {
    const raw = JSON.stringify(result);
    db.prepare(
      (replace ? "INSERT OR REPLACE" : "INSERT") +
        " INTO progress VALUES(?,?,?)",
    ).run(id, raw, hash([id, raw]));
  }
  function freeze(id: string, data: unknown) {
    const prior = get(id);
    if (prior === undefined) write(id, data);
    else requireCheck(hash(prior) === hash(data), "changed");
  }
  return {
    freeze,
    get,
    write,
    close() {
      db.close();
      lock.close();
    },
  };
}
export type Journal = ReturnType<typeof journal>;
export function recordLost(db: Journal) {
  const task = db.get<string | null>("dispatch");
  requireCheck(task, "no-interruption");
  if (!db.get(task)) db.write(task, { gate: "interrupted" });
  db.write("dispatch", null, true);
}
export async function run(
  db: Journal,
  cases: Fixture[],
  panel: Recipe[],
  infer: Infer,
  limit: number,
) {
  db.freeze("panel", { cases: hash(cases), panel });
  const unfinished = db.get<string | null>("dispatch");
  if (unfinished) {
    requireCheck(db.get(unfinished), "interrupted");
    db.write("dispatch", null, true);
  }
  let count = 0;
  const start = performance.now();
  async function invoke(
    id: Profile,
    job: Prompt,
    parse: (raw: unknown) => Result,
  ) {
    const key = "call-" + hash([id, job]);
    const previous = db.get<Result>(key);
    if (previous) return previous;
    requireCheck(
      count < limit && performance.now() - start < 7 * 60 * 1000,
      "slice",
    );
    let sent = false;
    const response: Answer = await infer(id, job, () => {
      requireCheck(!sent && !db.get("dispatch"));
      db.write("dispatch", key, true);
      sent = true;
      count++;
    });
    const result: Result = {
      ...(response.error ? { gate: response.error } : parse(response.raw)),
      stat: response.stat,
    };
    db.write(key, result);
    if (sent) db.write("dispatch", null, true);
    return result;
  }

  const eligible = cases.flatMap((article, index) =>
    article.sound ? [index] : [],
  );
  const generated = new Map<string, Result>();
  const key = (r: Recipe, i: number) => r.generator + "." + r.style + "." + i;
  const unique = <T>(values: T[]) => [...new Set(values)];
  // Interleave recipes per source within the same model. Group by model to
  // avoid testing model churn instead of comprehension. Each job is stateless.
  for (const id of unique(panel.map((r) => r.generator))) {
    const arms = panel.filter((r) => r.generator === id);
    for (const i of eligible) {
      const a = cases[i];
      for (const r of i % 2 ? arms : arms.slice().reverse()) {
        if (generated.has(key(r, i))) continue;
        const value =
          screening(a) === "eligible"
            ? await invoke(id, generation(a, r.style), (raw) =>
                decode(a, r.style, raw),
              )
            : { gate: "screen" };
        generated.set(key(r, i), value);
      }
    }
  }
  const runs: Run[] = [];
  for (const judge of unique(panel.map((r) => r.judge))) {
    for (const r of panel.filter((r) => r.judge === judge)) {
      const rows: Row[] = [];
      for (const index of eligible) {
        const a = cases[index],
          g = generated.get(key(r, index))!;
        const check = (draft: Draft) =>
          invoke(judge, review(a, draft), (raw) => ({
            gate: vote(draft, raw),
          }));
        const decision =
          g.gate === "passed" ? await check(g.draft!) : undefined;
        const match = async (p: Point | null) => {
          requireCheck(p);
          return check([p]);
        };
        const first = index % 2 === 0;
        const x = await match(first ? a.sound : a.fault);
        const y = await match(first ? a.fault : a.sound);
        const literal = extract(a);
        rows.push({
          index,
          generated: g,
          decision,
          passage: literal ? [literal] : undefined,
          controls: first ? { sound: x, fault: y } : { sound: y, fault: x },
        });
      }
      runs.push({ name: label(r), rows });
    }
  }
  const result = { runs };
  db.freeze("result", result);
  return { calls: count, runs: result.runs };
}
export function screenControls(cases: Fixture[]) {
  return cases.flatMap((a) =>
    a.sound && a.fault
      ? [{ sound: mechanical(a, [a.sound]), fault: mechanical(a, [a.fault]) }]
      : [],
  );
}
