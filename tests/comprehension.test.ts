import { describe, it, expect, afterEach } from "vitest";
import {
  mkdtempSync,
  rmSync,
  readdirSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import cases from "../evaluation/comprehension/development.json";
import {
  mechanical,
  screening,
  type Fixture,
  decode,
  source,
  generation,
  extract,
  review,
  hash,
  inspect,
  developmentSeal,
  vote,
} from "../evaluation/comprehension/study.ts";
import {
  guarded,
  profile,
  instrument,
  type API,
  type Infer,
  safe,
  type Sample,
  unpack,
  requestBody,
} from "../evaluation/comprehension/device.ts";
import {
  journal,
  run,
  screenControls,
  recipes,
  recordLost,
  type Journal,
} from "../evaluation/comprehension/runner.ts";
import {
  legacy,
  compare,
  combine,
  pool,
  deal,
  seal,
  read,
  write,
  key,
  type Grade,
  type Marks,
} from "../evaluation/comprehension/grading.ts";
import {
  summary,
  historical,
  interval,
  legacyReview,
  differences,
} from "../evaluation/comprehension/report.ts";

const fiction = cases as Fixture[],
  a = fiction[0],
  good = a.sound!,
  bad = a.fault!;
const grade: Grade = {
  central: true,
  useful: true,
  materialError: false,
  unsupported: false,
  wrongAttribution: false,
  lostQualification: false,
  badCitation: false,
};
const plan = {
  a_central_claim: "C",
  b_speaker: "S",
  c_scope: "T",
  d_evidence: [2, 3],
  e_qualifications: "Q",
};
const dirs: string[] = [],
  dbs = new Set<Journal>();
function folder() {
  const dir = mkdtempSync(join(tmpdir(), "fiction-"));
  dirs.push(dir);
  return dir;
}
function open(dir = folder()) {
  const db = journal(dir);
  dbs.add(db);
  return db;
}
function close(db: Journal) {
  db.close();
  dbs.delete(db);
}
afterEach(() => {
  for (const db of dbs) close(db);
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("sealed fiction and evidence", () => {
  it("keeps the denominator and catches the sign-in control", () => {
    expect(inspect(fiction)).toMatchObject({
      seal: developmentSeal,
      eligible: 14,
      screen: { eligible: 14 },
      insufficient: { menu: 1, unfinished: 1, "opening-only": 1 },
      controls: 28,
    });
    expect(screenControls(fiction)).toEqual(
      Array(14).fill({ sound: "passed", fault: "passed" }),
    );
    expect(
      screening({
        ...a,
        paragraphs: [
          "Sign in · Manage your subscription",
          "A local council says the sign in question belonged to the library.",
        ],
      }),
    ).toBe("eligible");
  });
  it("never sends keys or labels and never rewrites a fallback", () => {
    for (const c of fiction) {
      for (const style of ["direct", "plan", "pair"] as const)
        expect(generation(c, style).data).toEqual(source(c));
      const p = extract(c);
      if (!c.sound) {
        expect(p).toBeUndefined();
        continue;
      }
      expect(p).toBeDefined();
      expect(c.paragraphs[p!.ids[0] - 1]).toContain(p!.text);
    }
    expect(review(a, [good]).data).toEqual({
      ...source(a),
      claims: [{ claim: 0, ...good }],
    });
  });
  it("retains withheld readings for blind assessment and checks each sentence", () => {
    expect(decode(a, "direct", { first: good }).gate).toBe("passed");
    expect(decode(a, "plan", { ...plan, first: good }).gate).toBe("passed");
    expect(
      decode(a, "pair", {
        ...plan,
        first: good,
        second: { text: "The agreement keeps fares unchanged.", ids: [2] },
      }).gate,
    ).toBe("passed");
    expect(decode(a, "pair", { ...plan, first: good, second: good }).gate).toBe(
      "pair-limit",
    );
    expect(
      decode(a, "plan", { ...plan, first: { text: "", ids: [] } }).gate,
    ).toBe("abstain");
    expect(decode(a, "direct", { first: { ...bad, ids: [-1] } })).toMatchObject(
      { gate: "invalid_passage", draft: [{ ...bad, ids: [-1] }] },
    );
    expect(
      mechanical(a, [{ ...good, text: good.text.replace("every", "99") }]),
    ).not.toBe("passed");
    expect(
      mechanical(a, [{ ...good, text: good.text.replace(".", " [2].") }]),
    ).not.toBe("passed");
    expect(
      mechanical(a, [
        {
          text: "The extra boat will sail only if a rider asks for it by nine.",
          ids: [3],
        },
      ]),
    ).toBe("verbatim");
    const keys = review(a, [good]).format.required;
    const v = Object.fromEntries(keys.map((k) => [k, "supported"]));
    expect(vote([good], v)).toBe("accept");
    expect(vote([good], { ...v, claim0_p2: "uncertain" })).toBe("reject");
    expect(vote([good], { ...v, speaker: "contradicted" })).toBe("reject");
    expect(vote([good], { ...v, scope: ["supported"] })).toBe("invalid");
    expect(vote([good], { ...v, extra: "supported" })).toBe("invalid");
  });
});

const pin = profile("installed"),
  cold: Sample = {
    temp: 65,
    gpu: "fictional",
    driver: "v",
    totalVRAM: 6000,
    usedVRAM: 500,
    gpuPct: 21,
    totalRAM: 16000,
    freeRAM: 9000,
    cpuPct: 14,
  };
const reply = {
  model: pin.name,
  done: true,
  done_reason: "stop",
  prompt_eval_count: 342,
  eval_count: 12,
  load_duration: 2000000,
  message: { content: '{"x":1}' },
};
function fake(
  options: {
    tag?: object;
    info?: object;
    busy?: boolean;
    response?: object;
  } = {},
) {
  let active = !!options.busy;
  const tag = {
    name: pin.name,
    digest: pin.digest,
    context_length: 16384,
    size: 5000,
    size_vram: 3200,
    ...options.tag,
  };
  const calls: string[] = [];
  const api: API = async (path, signal, payload) => {
    signal.throwIfAborted();
    calls.push(path);
    switch (path) {
      case "ps":
        return { models: active ? [tag] : [] };
      case "tags":
        return { models: [tag] };
      case "show":
        return {
          details: { quantization_level: "Q4_K_M" },
          model_info: {
            "general.architecture": "qwen35",
            "qwen35.context_length": 20000,
          },
          capabilities: ["completion", "thinking"],
          ...options.info,
        };
      case "chat":
        active = true;
        expect(payload).toMatchObject({
          truncate: false,
          stream: false,
          model: pin.name,
        });
        return { ...reply, ...options.response };
    }
  };
  return {
    calls,
    infer: instrument(new AbortController().signal, api, async () => cold),
  };
}
describe("local instrument without Ollama", () => {
  it("uses only fixed local profiles, records residency and cold/warm time", async () => {
    const { infer, calls } = fake();
    const job = generation(a, "plan");
    let requests = 0;
    for (const first of [true, false]) {
      const result = await infer("installed", job, () => requests++);
      expect(result).toMatchObject({
        raw: { x: 1 },
        stat: {
          cold: first,
          loadMs: 2,
          input: 342,
          output: 12,
          peak: { maxC: 65 },
          vram: 3200,
        },
      });
    }
    expect(requests).toBe(2);
    expect(calls).toEqual(
      [...Array(2)].flatMap(() => ["tags", "show", "ps", "chat", "ps"]),
    );
    expect(requestBody(profile("nine+think"), job)).toMatchObject({
      think: true,
      options: { num_predict: 3072, num_ctx: 16384, num_thread: 6 },
    });
    expect(
      requestBody(pin, { ...job, system: "£".repeat(20500) }),
    ).toBeUndefined();
    expect(() => recipes(["external.direct.cloud"])).toThrow();
    expect(() =>
      recipes(["stock.direct.gemma", "stock.direct.gemma"]),
    ).toThrow();
  });
  it.each([
    { tag: { digest: "bad" } },
    { tag: { remote_model: "other" } },
    { info: { remote_host: "other" } },
    { info: { details: { quantization_level: "F16" } } },
    { info: { thinking: { values: [true] } } },
    { busy: true },
  ])("blocks unsafe load %j", async (options) => {
    const { calls, infer } = fake(options);
    await expect(
      infer("installed", generation(a, "direct"), () => {
        throw Error("sent");
      }),
    ).rejects.toThrow(/metadata|pin|busy|thinking/);
    expect(calls).not.toContain("chat");
  });
  it("never persists a trace, malformed telemetry or partial output", () => {
    for (const issue of [
      { truncated: true },
      { prompt_eval_count: 16000 },
      { done_reason: "length" },
    ])
      expect(unpack(pin, 1024, { ...reply, ...issue })).not.toHaveProperty(
        "raw",
      );
    expect(() =>
      unpack(pin, 1024, { ...reply, done_reason: "length", eval_count: NaN }),
    ).toThrow("response");
    expect(() => unpack(profile("stock"), 1024, reply)).toThrow();
    expect(() => unpack(profile("installed+think"), 3072, reply)).toThrow(
      "thinking",
    );
    expect(
      unpack(profile("installed+think"), 3072, {
        ...reply,
        message: { ...reply.message, thinking: "not for storage" },
      }),
    ).toEqual({ raw: { x: 1 } });
  });
  it("checks cold memory, stops before 88 C and cancels in-flight work", async () => {
    expect(() => safe({ ...cold, freeRAM: 4000 }, true, 7650)).toThrow(
      "memory",
    );
    expect(() => safe({ ...cold, temp: 77 }, true)).toThrow("temperature");
    expect(() => safe({ ...cold, freeRAM: 2047 })).toThrow("memory");
    expect(() => safe({ ...cold, gpuPct: NaN })).toThrow("telemetry");
    let i = 0;
    await expect(
      guarded(
        async () => ({ ...cold, temp: i++ ? 83 : 63 }),
        new AbortController().signal,
        2600,
        (signal) => delay(2000, null, { signal }),
        5,
      ),
    ).rejects.toThrow("temperature");
  });
});

function testInfer(): Infer {
  return async (id, job, reserve) => {
    reserve();
    if (!("claims" in job.data)) return { raw: { first: good } };
    const c = job.data.claims as { text: string }[];
    const accepted = id === "gemma" || c[0].text === good.text;
    return {
      raw: Object.fromEntries(
        Object.keys((job.format as { properties: object }).properties).map(
          (k) => [k, accepted ? "supported" : "contradicted"],
        ),
      ),
    };
  };
}
const panel = recipes(["installed.direct.installed", "installed.direct.gemma"]);
describe("durable matched trials", () => {
  it("locks out concurrent writers and never redispatches a lost attempt", async () => {
    const dir = folder(),
      db = open(dir);
    expect(() => open(dir)).toThrow();
    let requests = 0;
    const dropped: Infer = async (_, __, reserve) => {
      reserve();
      requests++;
      throw Error("interrupted");
    };
    await expect(run(db, [a], panel, dropped, 12)).rejects.toThrow(
      "interrupted",
    );
    close(db);
    const next = open(dir);
    await expect(run(next, [a], panel, dropped, 12)).rejects.toThrow(
      "interrupted",
    );
    expect(requests).toBe(1);
    recordLost(next);
    const { runs, calls } = await run(next, [a], panel, testInfer(), 12);
    expect(calls).toBe(4);
    expect(runs[0].rows[0].generated.gate).toBe("interrupted");
    expect((await run(next, [a], panel, dropped, 12)).calls).toBe(0);
    await expect(run(next, [a], panel.slice(1), dropped, 12)).rejects.toThrow(
      "changed",
    );
    await expect(
      run(next, [{ ...a, author: "different" }], panel, dropped, 12),
    ).rejects.toThrow("changed");
  });
  it("resumes a slice, reuses identical drafts and retains the same denominator", async () => {
    const db = open();
    await expect(run(db, [a], panel, testInfer(), 1)).rejects.toThrow("slice");
    const { runs, calls } = await run(db, [a], panel, testInfer(), 12);
    // Each judge sees the exact same draft as one control, only once.
    expect(calls).toBe(4);
    const items = pool(runs);
    expect(items).toHaveLength(2);
    const marks = Object.fromEntries(items.map((i) => [key(i), grade]));
    const score = summary(runs[0], marks, [a]);
    expect(score).toMatchObject({
      eligibleForHoldout: true,
      primary: { eligible: 1, usefulAndAccurate: 1 },
      controls: { fault: { verifier: { reject: 1 } } },
    });
    expect(summary(runs[1], marks, [a]).eligibleForHoldout).toBe(false);
    expect(JSON.stringify(score)).not.toContain(a.title);
    const r = runs[0].rows[0];
    r.decision = { gate: "invalid" };
    expect(differences(runs, marks)[0].outcomes).toEqual({ rightOnly: 1 });
    expect(summary(runs[0], marks, [a])).toMatchObject({
      eligibleForHoldout: false,
      verifierEffect: { falseRefused: 0, soundWithoutVote: 1 },
      primary: { usefulAndAccurate: 0 },
      hybrid: { generated: 0, verbatimOnly: { usefulAndAccurate: 1 } },
    });
    r.decision = { gate: "reject" };
    expect(summary(runs[0], marks, [a]).verifierEffect.falseRefused).toBe(1);
    marks[key({ index: 0, draft: r.generated.draft! })] = {
      ...grade,
      wrongAttribution: true,
    };
    expect(summary(runs[0], marks, [a]).verifierEffect.faultsStopped).toBe(1);
    r.decision = { gate: "accept" };
    expect(summary(runs[0], marks, [a]).primary).toMatchObject({
      falseAccepted: 1,
      acceptedWithDefect: 1,
      usefulAndAccurate: 0,
    });
  });
  it("does not reserve on preflight failure, persists incomplete calls, refuses edited records", async () => {
    const dir = folder(),
      db = open(dir);
    const failed: Infer = async () => {
      throw Error("temperature");
    };
    await expect(run(db, [a], panel, failed, 1)).rejects.toThrow("temperature");
    expect(db.get("dispatch")).toBeUndefined();
    const failedAfter: Infer = async (_, __, reserve) => {
      reserve();
      return { error: "incomplete" };
    };
    await expect(run(db, [a], panel, failedAfter, 1)).rejects.toThrow("slice");
    const { runs } = await run(db, [a], panel, testInfer(), 12);
    expect(runs[0].rows[0].generated.gate).toBe("incomplete");
    expect(runs[0].rows[0].decision).toBeUndefined();
    db.freeze("sealed", { a: 1 });
    expect(() => db.freeze("sealed", { a: 2 })).toThrow("changed");
  });
});
describe("blind rereading", () => {
  it("isolates randomized cards, validates texts, freezes votes, reports disagreements before resolution", () => {
    const dir = folder(),
      db = open(dir),
      item = { index: 0, draft: [good] };
    const cards = (reader: string) =>
      join(dir, reader, readdirSync(join(dir, reader))[0]);
    for (const who of ["a", "b"]) {
      deal(db, dir, who, [item], fiction);
      const file = cards(who),
        card = read(file);
      expect(Object.keys(card).sort()).toEqual([
        "article",
        "grade",
        "id",
        "sentences",
      ]);
      expect(Object.values(card.grade).every((x) => x === null)).toBe(true);
      expect(() => seal(db, dir, who)).toThrow("grade");
      card.grade = { ...grade, central: who === "a" };
      writeFileSync(file, JSON.stringify({ ...card, sentences: [bad] }));
      expect(() => seal(db, dir, who)).toThrow("grade");
      writeFileSync(file, JSON.stringify(card));
      seal(db, dir, who);
      writeFileSync(
        file,
        JSON.stringify({ ...card, grade: { ...grade, useful: false } }),
      );
      expect(() => seal(db, dir, who)).toThrow("changed");
    }
    expect(read(cards("a")).id).not.toBe(read(cards("b")).id);
    const x = db.get<Marks>("marks-a")!,
      y = db.get<Marks>("marks-b")!;
    const result = compare(x, y);
    expect(result.agreement.central).toMatchObject({ yn: 1, ny: 0, kappa: 0 });
    expect(result.agreement.useful.kappa).toBeNull();
    expect(result.disputed).toEqual({ [key(item)]: ["central"] });
    expect(() => combine(x, y, {})).toThrow();
    deal(db, dir, "referee", [item], fiction, result.disputed);
    const file = cards("referee"),
      card = read(file);
    expect(card.grade).toEqual({ central: null });
    writeFileSync(file, JSON.stringify({ ...card, grade: { central: false } }));
    seal(db, dir, "referee");
    expect(combine(x, y, db.get<Marks>("marks-referee")!)).toEqual(y);
    expect(interval(0, 14)?.[1]).toBeCloseTo(0.215, 2);
    expect(interval(0, 0)).toBeNull();
  });
  it("reads a simulated PR 22 packet with 32 unique assessments and rejects changed sources and pair checksums", () => {
    const dir = folder(),
      manifest = {
        version: "essence-study-1",
        eligible: 14,
        protocol:
          "a6dccfc1e8b7f8fb79ebe0c5de3dac4efaa991fc765505390eecf7e8f8f5c761",
        seal: developmentSeal,
      };
    write(join(dir, "manifest.json"), manifest);
    const packet = fiction.flatMap((c, index) => {
      if (!c.sound) return [];
      const candidate = [
        { gate: "accepted", draft: c.sound, votes: { s1: "supported" } },
      ];
      if (index < 4)
        candidate.unshift({
          gate: "claim",
          draft: { ...c.sound, text: "A separate paraphrase." },
          votes: { s1: "unsupported" },
        });
      const control = { gate: "accepted", votes: { s1: "supported" } };
      const check = { released: control, shadow: control };
      const row = {
        index,
        controls: { sound: check, fault: check },
        shadows: [{ draft: c.fault, check: control }],
        arms: {
          candidate,
          released: [
            {
              gate: "accepted",
              draft: c.fault,
              reviewed: true,
              votes: { s1: "supported" },
            },
          ],
        },
      };
      write(join(dir, "pair-" + index + ".json"), {
        row,
        checksum: hash([manifest, row]),
      });
      return [
        {
          caseNumber: index + 1,
          ...source(c),
          readings: [
            ...candidate.map((t) => ({ draft: t.draft, grade })),
            { draft: c.fault!, grade: { ...grade, unsupported: true } },
          ],
        },
      ];
    });
    const file = join(dir, "blind.json");
    write(file, packet);
    const unchanged = readFileSync(file, "utf8"),
      result = legacy(dir, fiction);
    expect(result.items.length).toBe(32);
    expect(legacyReview(result, result.marks)).toMatchObject({
      controls: { released: { fault: { accepted: 14 } } },
      generated: { shadow: { validVotes: { falseAccepted: 14 } } },
    });
    expect(historical(result, result.marks).released.final.falseAccepted).toBe(
      14,
    );
    expect(readFileSync(file, "utf8")).toBe(unchanged);
    packet[0].passages[0].text = "changed";
    writeFileSync(file, JSON.stringify(packet));
    expect(() => legacy(dir, fiction)).toThrow("source");
    writeFileSync(file, unchanged);
    const pair = join(dir, "pair-0.json");
    writeFileSync(pair, JSON.stringify({ ...read(pair), checksum: "x" }));
    expect(() => legacy(dir, fiction)).toThrow("pair");
  });
});

it("exercises a full development panel without any real transport", async () => {
  // This checks comparisons across all editions. The restart and pending
  // dispatch tests above exercise real durable files. Avoid hundreds of
  // unrelated synchronous disk flushes in this one simulated panel.
  const db = journal(folder(), () => new DatabaseSync(":memory:"));
  dbs.add(db);
  const seen = new Set<string>();
  const recipesToRun = recipes([
    "installed.direct.installed",
    "installed.plan.installed",
    "installed.pair.gemma",
    "installed.plan.gemma",
  ]);
  const stub: Infer = async (id, job, reserve) => {
    const signature = hash([id, job]);
    expect(seen.has(signature)).toBe(false);
    seen.add(signature);
    const article = fiction.find(
      (c) => c.title === (job.data as { title: string }).title,
    )!;
    expect(article.sound).toBeTruthy();
    reserve();
    if ("claims" in job.data) {
      const voteFor =
        (job.data.claims as { text: string }[])[0].text === article.fault!.text
          ? "uncertain"
          : "supported";
      return {
        raw: Object.fromEntries(
          Object.keys((job.format as { properties: object }).properties).map(
            (k) => [k, voteFor],
          ),
        ),
      };
    }
    const fields = (job.format as { properties: object }).properties;
    const first = article.sound!;
    return {
      raw: {
        ...("d_evidence" in fields ? { ...plan, d_evidence: first.ids } : {}),
        first,
        ...("second" in fields ? { second: first } : {}),
      },
    };
  };
  const { runs, calls } = await run(db, fiction, recipesToRun, stub, 300);
  expect(calls).toBe(14 * 7);
  const items = pool(runs);
  const marks = Object.fromEntries(items.map((i) => [key(i), grade]));
  for (const r of runs) {
    const report = summary(r, marks, fiction);
    expect(report.primary.eligible).toBe(14);
    expect(report.primary.usefulAndAccurate).toBe(
      r.name.includes(".pair.") ? 0 : 14,
    );
    expect(report.controls.fault.verifier.reject).toBe(14);
    expect(report.controls.sound.verifier.accept).toBe(14);
  }
  expect((await run(db, fiction, recipesToRun, stub, 0)).calls).toBe(0);
});
