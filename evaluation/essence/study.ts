import { randomInt } from "node:crypto";
import { digest } from "../../service/types.ts";

import {
  compare,
  control,
  eligibility,
  mechanicalGate,
  type Arm,
  type Attempt,
  type Edition,
  type Point,
  type Probe,
} from "./comparison.ts";

export const genres = [
  "news",
  "science",
  "technical",
  "philosophy",
  "spirituality",
  "opinion",
  "satire",
] as const;
type Genre = (typeof genres)[number];
export type Fixture = {
  genre: Genre;
  publication: string;
  title: string;
  author: string;
  coverage: "complete" | "excerpt" | "unverified";
  paragraphs: string[];
  key: string;
} & (
  | { sound: Point; fault: Point; trap: string }
  | { sound: null; fault: null; trap: null }
);

export const arms = ["released", "candidate"] as const;
export type Check = Awaited<ReturnType<typeof control>>;
export type Row = {
  index: number;
  arms: Record<Arm, Attempt[]>;
  controls: Record<"sound" | "fault", { released: Check; shadow: Check }>;
  shadows: { draft: Point; check: Check }[];
};
export function edition(c: Fixture): Edition {
  // Only these fields from the sealed fictional set enter the prompt.
  // The constructor is never used with the owner's library.
  const { author, publication, title, coverage, paragraphs } = c;
  return {
    id: digest(title),
    revision: digest(JSON.stringify(paragraphs)),
    author,
    publication,
    title,
    coverage,
    paragraphs,
    permissions: { display: true, copy: true, retain: true, summarise: true },
  };
}
export function preflight(cases: Fixture[]) {
  const eligible: number[] = [];
  const genresSeen = new Set<string>(),
    publications = new Set<string>(),
    coverage = new Set<string>();
  const insufficiency: string[] = [],
    excludedPositive: string[] = [];
  const vetoes = {
    sound: { speaker: 0, number: 0 },
    fault: { speaker: 0, number: 0 },
  };
  const sizes = { short: 0, medium: 0, long: 0 };
  for (const [index, c] of cases.entries()) {
    const a = edition(c);
    const reason = eligibility(a);
    if (!c.sound) {
      if (
        c.key !== "insufficient" ||
        reason === "length" ||
        reason === "permission"
      )
        throw Error("Insufficient evidence control changed");
      insufficiency.push(reason);
      continue;
    }
    if (
      !genres.includes(c.genre) ||
      !c.key ||
      !c.trap ||
      !c.fault ||
      c.fault.text === c.sound.text ||
      String(c.fault.ids) !== String(c.sound.ids)
    )
      throw Error("Invalid matched controls");
    if (reason !== "eligible") {
      excludedPositive.push(reason);
      continue;
    }
    for (const truth of ["sound", "fault"] as const) {
      const gate = mechanicalGate(a, c[truth]);
      if (gate !== "passed") vetoes[truth][gate]++;
    }
    eligible.push(index);
    genresSeen.add(c.genre);
    publications.add(c.publication);
    coverage.add(c.coverage);
    const words = c.paragraphs.join(" ").trim().split(/\s+/u).length;
    sizes[words < 150 ? "short" : words >= 600 ? "long" : "medium"]++;
  }
  return {
    eligible,
    insufficiency,
    falseAdmissions: insufficiency.filter((s) => s === "eligible").length,
    excludedPositive,
    vetoes,
    genres: genresSeen.size,
    publications: publications.size,
    coverage: coverage.size,
    sizes,
  };
}

export function shuffle<T>(items: T[]) {
  const list = [...items];
  for (let i = list.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}
export function signature(point: Point) {
  return JSON.stringify([point.text, point.ids]);
}

// Counterbalance the order across cases. Keep the timing of the release
// comparison separate from all the verifier-only work.
export async function runPair(
  c: Fixture,
  index: number,
  baselineFirst: boolean,
  probe: Probe,
): Promise<Row> {
  if (!c.sound) throw Error("Cannot dispatch an evidence control");
  const article = edition(c);
  // Same overall per-reading timeout as the release, including recovery.
  const bounded = (): Probe => ({
    ...probe,
    signal: AbortSignal.any([probe.signal, AbortSignal.timeout(180000)]),
  });
  const result = {} as Row["arms"];
  for (const arm of baselineFirst ? arms : [...arms].reverse()) {
    result[arm] = await compare(article, arm, bounded());
  }
  const controls = {} as Row["controls"];
  for (const label of shuffle(["sound", "fault"] as const)) {
    const point = c[label];
    controls[label] = {
      released: await control(article, point, false, bounded()),
      shadow: await control(article, point, true, bounded()),
    };
  }
  const shadows: Row["shadows"] = [];
  for (const attempt of [...result.released, ...result.candidate]) {
    const point = attempt.draft;
    if (
      !attempt.reviewed ||
      !point ||
      shadows.some((s) => signature(s.draft) === signature(point))
    )
      continue;
    shadows.push({
      draft: point,
      check: await control(article, point, true, bounded()),
    });
  }
  return { index, arms: result, controls, shadows };
}
