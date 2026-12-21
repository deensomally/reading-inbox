import { randomInt, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Journal, Run } from "./runner.ts";
import {
  hash,
  type Draft,
  type Fixture,
  type Point,
  source,
  developmentSeal,
  requireCheck,
} from "./study.ts";

export const axes = [
  "central",
  "useful",
  "materialError",
  "unsupported",
  "wrongAttribution",
  "lostQualification",
  "badCitation",
] as const;
export type Axis = (typeof axes)[number];
export type Grade = Record<Axis, boolean>;
export type Marks = Record<string, Grade>;
export function accurate(g: Grade) {
  return (
    g.central &&
    !g.materialError &&
    !g.unsupported &&
    !g.wrongAttribution &&
    !g.lostQualification &&
    !g.badCitation
  );
}
export const useful = (g: Grade) => accurate(g) && g.useful;
export type Item = { index: number; draft: Draft };
export const key = ({ index, draft }: Item) =>
  hash([index, draft.map((p) => [p.text, p.ids])]);
export function pool(runs: Run[]) {
  const seen = new Map<string, Item>();
  for (const { rows } of runs)
    for (const { index, passage, generated } of rows)
      for (const draft of [generated.draft, passage])
        if (draft) seen.set(key({ index, draft }), { index, draft });
  return [...seen.values()];
}

export const read = (file: string) =>
  JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
export function write(file: string, value: unknown) {
  writeFileSync(file, JSON.stringify(value, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx",
    flush: true,
  });
}
const complete = (grade: Grade, fields: readonly Axis[]) =>
  grade &&
  Object.keys(grade).length === fields.length &&
  fields.every((f) => typeof grade[f] === "boolean");
type Card = {
  id: string;
  article: ReturnType<typeof source>;
  sentences: Draft;
};
type Entry = { card: Card; token: string; fields: readonly Axis[] };
function make(
  items: Item[],
  cases: Fixture[],
  disputes?: Record<string, Axis[]>,
) {
  const list: Entry[] = [];
  for (const item of items) {
    const token = key(item);
    const fields = disputes ? disputes[token] : axes;
    if (!fields?.length) continue;
    const n = randomInt(list.length + 1);
    list.splice(n, 0, {
      token,
      fields,
      card: {
        id: randomUUID(),
        article: source(cases[item.index]),
        sentences: item.draft,
      },
    });
  }
  return list;
}
export function deal(
  db: Journal,
  dir: string,
  reader: string,
  items: Item[],
  cases: Fixture[],
  disputes?: Record<string, Axis[]>,
) {
  const name = "deck-" + reader;
  const deck = db.get<Entry[]>(name) ?? make(items, cases, disputes);
  db.freeze(name, deck);
  const path = join(dir, reader);
  if (!existsSync(path)) {
    const temp = path + "." + randomUUID();
    mkdirSync(temp, { mode: 0o700 });
    for (const { card, fields } of deck)
      write(join(temp, card.id + ".json"), {
        ...card,
        grade: Object.fromEntries(fields.map((f) => [f, null])),
      });
    renameSync(temp, path);
  }
  return deck.length;
}
export function seal(db: Journal, dir: string, reader: string) {
  const deck = db.get<Entry[]>("deck-" + reader);
  const path = join(dir, reader);
  requireCheck(
    deck &&
      readdirSync(path).filter((f) => f.endsWith(".json")).length ===
        deck.length,
    "cards",
  );
  const marks: Marks = {};
  for (const { card, token, fields } of deck) {
    const { grade, ...observed } = read(join(path, card.id + ".json"));
    requireCheck(
      isDeepStrictEqual(card, observed) && complete(grade, fields),
      "grade",
    );
    marks[token] = Object.fromEntries(
      fields.map((k) => [k, grade[k]]),
    ) as Grade;
  }
  db.freeze("marks-" + reader, marks);
  return { count: deck.length, seal: hash(marks) };
}

export function compare(a: Marks, b: Marks) {
  const keys = Object.keys(a);
  requireCheck(
    keys.length &&
      keys.length === Object.keys(b).length &&
      keys.every(
        (k) =>
          Object.hasOwn(b, k) && complete(a[k], axes) && complete(b[k], axes),
      ),
    "marks",
  );
  const disputed: Record<string, Axis[]> = {};
  const ratio = (n: number, d: number) => (d ? n / d : null);
  const agreement = Object.fromEntries(
    [...axes, "usefulAndAccurate" as const].map((field) => {
      let yy = 0,
        yn = 0,
        ny = 0,
        nn = 0;
      const test = (g: Grade) =>
        field === "usefulAndAccurate" ? useful(g) : g[field];
      for (const token of keys) {
        const x = test(a[token]),
          y = test(b[token]);
        if (x && y) yy++;
        else if (x) yn++;
        else if (y) ny++;
        else nn++;
        if (x !== y && field !== "usefulAndAccurate")
          (disputed[token] ??= []).push(field);
      }
      const n = keys.length,
        e = (yy + yn) * (yy + ny) + (nn + yn) * (nn + ny);
      return [
        field,
        {
          yy,
          yn,
          ny,
          nn,
          observed: (yy + nn) / n,
          positive: ratio(2 * yy, 2 * yy + yn + ny),
          negative: ratio(2 * nn, 2 * nn + yn + ny),
          kappa: ratio((yy + nn) * n - e, n * n - e),
        },
      ];
    }),
  );
  return { agreement, disputed };
}
export function combine(a: Marks, b: Marks, referee: Marks) {
  const { disputed } = compare(a, b);
  const final = structuredClone(a);
  requireCheck(Object.keys(disputed).length === Object.keys(referee).length);
  for (const [k, fields] of Object.entries(disputed)) {
    requireCheck(complete(referee[k], fields));
    for (const f of fields) final[k][f] = referee[k][f];
  }
  return final;
}

// Parse only the sealed PR 22 format. Never open the service database.
// Exact draft and article equality are checked independently of the first grades.
type Attempt = {
  gate: string;
  draft?: Point;
  reviewed?: boolean;
  votes?: Record<string, string>;
};
export type History = {
  items: Item[];
  arms: Record<
    "released" | "candidate",
    { index: number; attempts: Attempt[] }[]
  >;
  controls: Record<
    "released" | "shadow",
    Record<
      "sound" | "fault",
      { accepted: number; refused: number; missing: number }
    >
  >;
  voters: { token: string; released: Attempt; shadow: Attempt }[];
  marks: Marks;
  receipt: string;
};
export function legacy(
  dir: string,
  cases: Fixture[],
  gradedFile = join(dir, "blind.json"),
): History {
  const manifest = read(join(dir, "manifest.json"));
  requireCheck(
    hash(cases) === developmentSeal &&
      manifest.seal === developmentSeal &&
      manifest.version === "essence-study-1" &&
      manifest.protocol ===
        "a6dccfc1e8b7f8fb79ebe0c5de3dac4efaa991fc765505390eecf7e8f8f5c761" &&
      manifest.eligible === 14,
    "manifest",
  );
  const seen = new Map<string, Item>(),
    pending = new Set<number>();
  const arms: History["arms"] = { released: [], candidate: [] };
  const checksums: string[] = [];
  const blank = () => ({ accepted: 0, refused: 0, missing: 0 });
  const controls = {
    released: { sound: blank(), fault: blank() },
    shadow: { sound: blank(), fault: blank() },
  };
  const voters: History["voters"] = [];

  for (const [index, c] of cases.entries()) {
    if (!c.sound) continue;
    const { row, checksum } = read(join(dir, "pair-" + index + ".json"));
    requireCheck(
      row.index === index && checksum === hash([manifest, row]),
      "pair",
    );
    checksums.push(checksum);
    for (const mode of ["released", "shadow"] as const) {
      for (const kind of ["sound", "fault"] as const) {
        const t: Attempt = row.controls[kind][mode];
        controls[mode][kind][
          !t.votes ? "missing" : t.gate === "accepted" ? "accepted" : "refused"
        ]++;
      }
    }
    const unique = new Set<string>();
    for (const { draft, check } of row.shadows) {
      const token = key({ index, draft: [draft] });
      const released = [...row.arms.released, ...row.arms.candidate].find(
        (a: Attempt) =>
          a.reviewed && a.draft && isDeepStrictEqual(a.draft, draft),
      );
      requireCheck(released && !unique.has(token), "pair");
      unique.add(token);
      voters.push({ token, released, shadow: check });
    }
    pending.add(index);
    for (const arm of ["released", "candidate"] as const) {
      const attempts: Attempt[] = row.arms[arm];
      requireCheck([1, 2].includes(attempts.length));
      arms[arm].push({ index, attempts });
      for (const t of attempts) {
        if (!t.draft) {
          requireCheck(t.gate !== "accepted");
          continue;
        }
        const item = { index, draft: [t.draft] };
        seen.set(key(item), item);
      }
    }
  }
  requireCheck(
    seen.size === 32 &&
      readdirSync(dir).filter((n) => /^pair-.*\.json$/.test(n)).length === 14,
    "drafts",
  );
  const file = read(gradedFile);
  const marks: Marks = {};
  for (const { caseNumber, readings, ...metadata } of file) {
    const index = caseNumber - 1;
    requireCheck(
      Number.isInteger(caseNumber) &&
        pending.delete(index) &&
        isDeepStrictEqual(metadata, source(cases[index])),
      "source",
    );
    for (const { draft, grade } of readings) {
      const k = key({ index, draft: [draft] });
      requireCheck(
        isDeepStrictEqual(seen.get(k)?.draft, [draft]) &&
          !marks[k] &&
          complete(grade, axes),
        "grade",
      );
      marks[k] = grade;
    }
  }
  requireCheck(!pending.size && Object.keys(marks).length === seen.size);
  return {
    items: [...seen.values()],
    arms,
    controls,
    voters,
    marks,
    receipt: hash([checksums, file]),
  };
}
