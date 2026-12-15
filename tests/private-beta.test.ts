import { fullDepths } from "../shared/reading-preferences.ts";
import { deliverUpdate } from "./ai/delivery.ts";
import { spawnSync } from "node:child_process";
import {
  inspectDiagnostic,
  listDiagnostics,
  deleteDiagnostic,
  replayDiagnostic,
} from "../service/beta-diagnostics.ts";
import { summaryCacheKey } from "../service/summaries.ts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Catalog } from "../service/catalog.ts";
import { parseFeed } from "../service/parser.ts";
import { PrivateBeta } from "../service/private-beta.ts";
import { EssenceQueue } from "../service/essence-queue.ts";
import {
  betaEngine,
  betaModel,
  betaPolicy,
  summaryDepths,
} from "../shared/summary.ts";
import {
  fixtureFeed,
  fixtureTransport,
  groundedAnswer,
  recordedResponse,
  soundReview,
  source,
} from "./ai/terra-fixture.ts";
import { draftEnvelope, readTerraReply } from "../service/terra.ts";
import { summaryInput } from "../service/summary-provider.ts";
import { feedApp } from "../service/app.ts";

let dir: string, db: Catalog, now: number;
const owner = "local";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rb-personal-beta-"));
  db = new Catalog(join(dir, "feeds.sqlite"));
  db.depths.exchange(owner, fullDepths);
  now = Date.UTC(2026, 11, 10);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});
function restart() {
  db.close();
  db = new Catalog(join(dir, "feeds.sqlite"));
}
function deliver(slug: string, parts = source, license?: string) {
  const url = "https://publisher.example.org/" + slug;
  const edition = {
    url,
    aliases: [url],
    etag: null,
    modified: null,
    freshness: null,
    noStore: false,
    parsed: parseFeed(fixtureFeed(slug, parts, license), url),
  };
  now += 3600000;
  deliverUpdate(db, owner, edition, now);
  return db.articles(owner, 100).items.find((row) => row.title === slug)!;
}
function service(stub = fixtureTransport()) {
  const s = new PrivateBeta(db, { ...stub, now: () => now });
  return { s, q: new EssenceQueue(db, s, () => now), stub };
}
it("ignores previous approvals, protects activation and spending defaults, and leaves a populated library on demand", async () => {
  db.db.prepare("INSERT INTO ai_preferences VALUES(?,1,700,9)").run(owner);
  const old = deliver("archive");
  const { s, q, stub } = service();
  expect(s.settings(owner)).toMatchObject({
    enabled: false,
    capCents: 500,
    beta: { keyPresent: true, historical: 1 },
  });
  expect(() => s.configure(owner, true, 500)).toThrow(/Review/);
  expect(() => s.configure(owner, true, 501, betaPolicy)).toThrow(/cap/);
  expect(() =>
    new PrivateBeta(db, { key: () => undefined }).configure(
      owner,
      true,
      500,
      betaPolicy,
    ),
  ).toThrow(/service/);
  expect(() => s.request(owner, old.id, old.revision, "brief")).toThrow(/off/);
  s.configure(owner, true, 500, betaPolicy);
  await q.tick();
  expect(stub.wires).toHaveLength(0);
  deliver("recent");
  const latest = deliver("latest");
  await q.tick();
  expect(q.previews(owner, [old.id, latest.id]).map((row) => row.id)).toEqual([
    latest.id,
  ]);
  expect(s.settings(owner).beta).toMatchObject({ historical: 1, pending: 1 });
  const newVersion = deliver("archive", [
    ...source,
    "A second survey is planned.",
  ]);
  expect(newVersion.revision).not.toBe(old.revision);
  await q.tick();
  await q.tick();
  expect(q.previews(owner, [old.id])[0].summary.revision).toBe(
    newVersion.revision,
  );
  expect(stub.wires).toHaveLength(6);
  s.configure(owner, false, 500);
  deliver("paused");
  s.configure(owner, true, 500, betaPolicy);
  await q.tick();
  expect(stub.wires).toHaveLength(6);
});
it("requests all three depths from the same source, separates a partial edition label and review, and caches across restart and disable", async () => {
  const a = deliver("inlet"),
    { s, stub } = service();
  s.configure(owner, true, 500, betaPolicy);
  for (const depth of summaryDepths) {
    const pair = await Promise.all([
      s.request(owner, a.id, a.revision, depth),
      s.request(owner, a.id, a.revision, depth),
    ]);
    expect(pair[0]).toEqual(pair[1]);
    expect(pair[0]).toMatchObject({
      coverage: "excerpt",
      engine: betaEngine,
      depth,
    });
    if (depth === "understanding") expect(pair[0].paragraphs).toHaveLength(2);
  }
  expect(stub.wires).toHaveLength(6);
  expect(
    stub.wires
      .filter((w) => w.text.format.name === "summary")
      .map((w) =>
        JSON.parse(w.input).passages.map((p: { text: string }) => p.text),
      ),
  ).toEqual([source, source, source]);
  for (const wire of stub.wires) {
    expect(wire).toMatchObject({
      model: betaModel,
      store: false,
      service_tier: "default",
      reasoning: { effort: "medium" },
      text: { format: { strict: true } },
    });
    expect(wire).not.toHaveProperty("tools");
    expect(JSON.stringify(wire)).not.toContain("test-only");
  }
  expect(s.settings(owner)).toMatchObject({
    estimatedMicros: 6 * 3248,
    reservedMicros: 0,
  });
  restart();
  const resumed = service(stub);
  expect(resumed.s.settings(owner).enabled).toBe(true);
  resumed.s.configure(owner, false, 500);
  await resumed.s.request(owner, a.id, a.revision, "understanding");
  expect(stub.wires).toHaveLength(6);
});
it("suspends between generation and review at the cap and resumes the same draft after restart", async () => {
  const a = deliver("inlet"),
    { s, stub } = service();
  const generation = draftEnvelope({
    ...summaryInput(source, "essence", "excerpt"),
    personalBeta: true,
  });
  // Leave precisely enough headroom for generation. A review must reserve separately.
  s.configure(owner, true, 5, betaPolicy);
  db.db
    .prepare(
      "INSERT INTO ai_usage(key,owner,month,state,micros) VALUES('earlier',?,'2026-12','settled',?)",
    )
    .run(owner, 50000 - generation.maximum);
  db.db
    .prepare(
      "INSERT INTO ai_receipts(usage_id,engine,location,started) VALUES(1,?,'external',?)",
    )
    .run(betaEngine, now);
  await expect(
    s.request(owner, a.id, a.revision, "essence"),
  ).rejects.toMatchObject({ code: "budget" });
  expect(stub.wires.map((w) => w.text.format.name)).toEqual(["summary"]);
  expect(db.db.prepare("SELECT phase FROM beta_work").get()?.phase).toBe(
    "review",
  );
  restart();
  const resumed = service(stub).s;
  resumed.configure(owner, true, 10, betaPolicy);
  await resumed.request(owner, a.id, a.revision, "essence");
  expect(stub.wires.map((w) => w.text.format.name)).toEqual([
    "summary",
    "source_review",
  ]);
});
it("keeps an uncertain dispatched review reserved across month rollover and restart, and deduplicates it", async () => {
  const a = deliver("inlet"),
    stub = fixtureTransport((w) => {
      if (w.text.format.name === "source_review")
        throw Error("private network detail");
      return groundedAnswer(w);
    });
  const { s } = service(stub);
  s.configure(owner, true, 500, betaPolicy);
  await expect(
    s.request(owner, a.id, a.revision, "brief"),
  ).rejects.toMatchObject({ code: "unsettled" });
  const held = s.settings(owner).reservedMicros;
  expect(held).toBeGreaterThan(0);
  now = Date.UTC(2027, 0, 1);
  restart();
  const second = service(stub).s;
  expect(second.settings(owner)).toMatchObject({
    reservedMicros: held,
    estimatedMicros: 0,
  });
  await expect(
    second.request(owner, a.id, a.revision, "brief"),
  ).rejects.toMatchObject({ code: "unsettled" });
  expect(stub.wires).toHaveLength(2);
});
it("shows advisory uncertainty, but refuses explicit contradictions, broken claim partitions and unsupported citations", async () => {
  const cases = [
    ["uncertain", "shown"],
    ["insufficient", "shown"],
    ["unsupported", "unsupported_claim"],
    ["partition", "invalid_review"],
    ["outside", "invalid_review"],
  ] as const;
  for (const [caseName, outcome] of cases) {
    const a = deliver(caseName);
    const stub = fixtureTransport((w) => {
      if (w.text.format.name === "summary") return groundedAnswer(w);
      const v = soundReview(w);
      if (caseName === "insufficient") v.workAtDepth = caseName;
      else if (caseName === "partition")
        v.units[0].claims[0].text = "Only a fragment";
      else if (caseName === "outside") v.units[0].claims[0].passages = [99];
      else v.units[0].claims[0].status = caseName;
      return v;
    });
    const { s } = service(stub);
    s.configure(owner, true, 500, betaPolicy);
    if (outcome === "shown")
      await expect(
        s.request(owner, a.id, a.revision, "brief"),
      ).resolves.toMatchObject({ advisory: true });
    else {
      await expect(
        s.request(owner, a.id, a.revision, "brief"),
      ).rejects.toMatchObject({ code: outcome });
      await expect(
        s.request(owner, a.id, a.revision, "brief"),
      ).rejects.toMatchObject({ code: outcome });
    }
    expect(stub.wires).toHaveLength(2);
  }
});
it.each([
  "anchor",
  "prose quote",
  "reference",
  "refused",
  "repair",
  "second invalid",
])(
  "enforces source constraints and meters at most one formatting repair: %s",
  async (variant) => {
    const a = deliver("inlet"),
      stub = fixtureTransport((w, n) => {
        if (w.text.format.name === "source_review") return soundReview(w);
        const out = groundedAnswer(w),
          p = out.answer.paragraphs[0];
        if (variant === "anchor") p.evidence[0].quote = "Invented source text";
        if (variant === "prose quote")
          p.text = "The office reported “zero uncertainty” on Monday.";
        if (variant === "reference") p.evidence[0].id = 25;
        if (variant === "refused")
          return { answer: { kind: "insufficient_evidence" } };
        if (variant === "second invalid" || (variant === "repair" && n === 1))
          p.text += " Another sentence.";
        return out;
      });
    const { s } = service(stub);
    s.configure(owner, true, 500, betaPolicy);
    if (variant === "repair") {
      await s.request(owner, a.id, a.revision, "essence");
      expect(stub.wires[1].instructions).toContain("formatting check");
      expect(stub.wires[1].input).toBe(stub.wires[0].input);
    } else {
      const code =
        variant === "refused"
          ? "insufficient_evidence"
          : variant === "reference"
            ? "invalid_passage"
            : variant === "anchor" || variant === "prose quote"
              ? "unsupported_anchor"
              : "invalid_summary";
      for (let i = 0; i < 2; i++)
        await expect(
          s.request(owner, a.id, a.revision, "essence"),
        ).rejects.toMatchObject({ code });
    }
    const expected =
      variant === "repair" ? 3 : variant === "second invalid" ? 2 : 1;
    expect(stub.wires).toHaveLength(expected);
    expect(s.settings(owner).estimatedMicros).toBe(expected * 3248);
  },
);
it("allows collecting and serving Original during generation, prioritises a reader, and honours disable between paid calls", async () => {
  const old = deliver("old");
  let release!: () => void;
  const wait = new Promise<void>((r) => (release = r));
  const stub = fixtureTransport(async (w, n) => {
    if (n === 1) await wait;
    return w.text.format.name === "summary"
      ? groundedAnswer(w)
      : soundReview(w);
  });
  const { s, q } = service(stub);
  s.configure(owner, true, 500, betaPolicy);
  const brief = s.request(owner, old.id, old.revision, "brief");
  const newer = deliver("autonomous");
  await q.tick();
  expect(stub.wires).toHaveLength(1);
  expect(db.article(owner, newer.id).paragraphs).toEqual(source);
  s.configure(owner, false, 500);
  release();
  await expect(brief).rejects.toMatchObject({ code: "disabled" });
  expect(s.settings(owner)).toMatchObject({
    estimatedMicros: 3248,
    reservedMicros: 0,
  });
  await q.tick();
  expect(stub.wires).toHaveLength(1);
});
it("rechecks the current source, drops obsolete drafts, and never discloses local-only or missing text", async () => {
  const a = deliver("inlet");
  let release!: () => void;
  const wait = new Promise<void>((r) => (release = r));
  const stub = fixtureTransport(async (w) => {
    await wait;
    return groundedAnswer(w);
  });
  const { s } = service(stub);
  s.configure(owner, true, 500, betaPolicy);
  const work = s.request(owner, a.id, a.revision, "brief");
  const newer = deliver("inlet", source, "Local processing only.");
  release();
  await expect(work).rejects.toMatchObject({ code: "edition_changed" });
  expect(db.db.prepare("SELECT count(*) n FROM beta_work").get()?.n).toBe(0);
  expect(() => s.request(owner, a.id, newer.revision, "brief")).toThrow(
    /external processor/,
  );
  const missing = deliver("missing", []);
  expect(() =>
    s.request(owner, missing.id, missing.revision, "brief"),
  ).toThrow();
  const short = deliver("teaser", ["Will the harbour reopen?"]);
  expect(() => s.request(owner, short.id, short.revision, "brief")).toThrow(
    /point/,
  );
  expect(stub.wires).toHaveLength(1);
});
it("requires paired API access and an explicit policy decision even with a configured credential", async () => {
  const stub = fixtureTransport(),
    catalog = new Catalog(":memory:");
  const { app } = feedApp(catalog, { privateBeta: stub });
  const headers = { authorization: "Bearer " + catalog.credential(owner) };
  try {
    const payload = { enabled: true, capCents: 25, approval: betaPolicy };
    expect(
      (await app.inject({ method: "POST", url: "/api/ai", payload }))
        .statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/ai",
          headers,
          payload: { enabled: true, capCents: 25 },
        })
      ).json().error,
    ).toBe("approval_required");
    const config = await app.inject({
      method: "POST",
      url: "/api/ai",
      headers,
      payload,
    });
    expect(config.json()).toMatchObject({
      enabled: true,
      capCents: 25,
      beta: { keyPresent: true },
    });
    expect(config.body).not.toContain("test-only");
    expect(stub.wires).toHaveLength(0);
  } finally {
    await app.close();
  }
});
it("accepts a recorded Standard medium receipt and holds unexpected model, tier and out-of-bounds usage", async () => {
  const bound = draftEnvelope({
    ...summaryInput(source, "brief", "excerpt"),
    personalBeta: true,
  });
  const d = await recordedResponse(JSON.parse(bound.wire), {}, 1).json();
  expect(readTerraReply(d, bound).receipt.micros).toBe(3248);
  for (const patch of [
    { model: "other" },
    { service_tier: "priority" },
    { reasoning: { effort: "high" } },
    { usage: { ...d.usage, output_tokens: bound.output + 1 } },
  ])
    expect(() => readTerraReply({ ...d, ...patch }, bound)).toThrow(/receipt/);
});

it("starts interactive work while an older background Essence is awaiting the provider", async () => {
  const foreground = deliver("old for reading");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const stub = fixtureTransport(async (w, index) => {
    if (index === 1) await gate;
    return w.text.format.name === "summary"
      ? groundedAnswer(w)
      : soundReview(w);
  });
  const { s, q } = service(stub);
  s.configure(owner, true, 25, betaPolicy);
  const incoming = deliver("new for queue");
  const tick = q.tick();
  try {
    expect(stub.wires).toHaveLength(1);
    await s.request(owner, foreground.id, foreground.revision, "brief");
    expect(stub.wires.map((w) => w.text.format.name)).toEqual([
      "summary",
      "summary",
      "source_review",
    ]);
  } finally {
    release();
    await tick;
  }
  expect(q.previews(owner, [incoming.id])).toHaveLength(1);
});
it("releases a rejected configuration reservation and stops automatic dispatch until corrected", async () => {
  const a = deliver("manual");
  const stub = fixtureTransport((w, n) =>
    n === 1
      ? new Response(null, { status: 401 })
      : w.text.format.name === "summary"
        ? groundedAnswer(w)
        : soundReview(w),
  );
  const { s, q } = service(stub);
  s.configure(owner, true, 25, betaPolicy);
  deliver("incoming");
  await q.tick();
  expect(s.settings(owner)).toMatchObject({
    estimatedMicros: 0,
    reservedMicros: 0,
  });
  await expect(
    s.request(owner, a.id, a.revision, "brief"),
  ).rejects.toMatchObject({ code: "provider_setup" });
  await q.tick();
  expect(stub.wires).toHaveLength(1);
  s.configure(owner, true, 25, betaPolicy);
  await q.tick();
  expect(stub.wires).toHaveLength(3);
});

it.each([
  "The report describes ‘the harbour office’s final confirmation’.",
  "The report cites a finding («zero instrument risk»).",
])(
  "rejects a misquoted phrase even with internal apostrophes or enclosed punctuation",
  async (text) => {
    const a = deliver("quoted");
    const stub = fixtureTransport((w) => {
      const v = groundedAnswer(w);
      v.answer.paragraphs[0].text = text;
      return v;
    });
    const { s } = service(stub);
    s.configure(owner, true, 25, betaPolicy);
    await expect(
      s.request(owner, a.id, a.revision, "essence"),
    ).rejects.toMatchObject({ code: "unsupported_anchor" });
    expect(stub.wires).toHaveLength(1);
  },
);

it("avoids unrecommended generation by default, preserves old caches while paused after restart, and reassesses revisions", async () => {
  const a = deliver("dispatch", [
    "The estuary council elected a new chair.",
    "11 of the 14 delegates voted.",
    "The new term begins in April.",
  ]);
  const { s, stub } = service();
  s.configure(owner, true, 25, betaPolicy);
  expect(() => s.request(owner, a.id, a.revision, "brief")).toThrow(
    /Essence is recommended/,
  );
  expect(() => s.request(owner, a.id, a.revision, "understanding")).toThrow(
    /Essence is recommended/,
  );
  expect(stub.wires).toHaveLength(0);
  expect(s.settings(owner)).toMatchObject({
    estimatedMicros: 0,
    reservedMicros: 0,
  });
  const { summaryCacheKey } = await import("../service/summaries.ts");
  const old = {
    engine: betaEngine,
    revision: a.revision,
    coverage: a.coverage,
    depth: "brief",
    paragraphs: ["The estuary council elected a new chair."],
    evidence: [[1]],
  };
  const key = summaryCacheKey(
    owner,
    a.id,
    a.revision,
    db.article(owner, a.id),
    "brief",
    betaEngine,
  );
  db.db
    .prepare("INSERT INTO ai_cache VALUES(?,?,?,?)")
    .run(key, a.id, a.revision, JSON.stringify(old));
  restart();
  const resumed = service(stub).s;
  resumed.configure(owner, false, 25);
  await expect(
    resumed.request(owner, a.id, a.revision, "brief", false, "cached"),
  ).resolves.toEqual(old);
  resumed.configure(owner, true, 25, betaPolicy);
  expect(() =>
    resumed.request(owner, a.id, a.revision, "understanding", false, "cached"),
  ).toThrow(/no saved summary/);
  const revised = deliver("dispatch", source);
  expect(() =>
    resumed.request(owner, a.id, a.revision, "brief", false, "cached"),
  ).toThrow();
  await resumed.request(owner, a.id, revised.revision, "understanding");
  expect(stub.wires).toHaveLength(2);
});

it("reviews and caches an explicitly requested Understanding beyond the recommendation", async () => {
  const parts = [
    "By June Bell: A footbridge lets walkers reach the inlet.",
    "By Ada Kern: The ferry can carry heavy cargo.",
    "By Tom Lane: The ferry may stop during storms.",
  ];
  const a = deliver("crossings", parts);
  const stub = fixtureTransport((w) =>
    w.text.format.name === "summary"
      ? {
          answer: {
            kind: "answered",
            paragraphs: [
              {
                text: "The ferry can carry heavy cargo, although it may stop during storms.",
                evidence: [
                  { id: 2, quote: "can carry heavy cargo" },
                  { id: 3, quote: "may stop during storms" },
                ],
              },
            ],
          },
        }
      : soundReview(w),
  );
  const { s } = service(stub);
  s.configure(owner, true, 25, betaPolicy);
  expect(() => s.request(owner, a.id, a.revision, "understanding")).toThrow(
    /Brief brings together/,
  );
  const answer = await s.request(
    owner,
    a.id,
    a.revision,
    "understanding",
    false,
    "detail",
  );
  expect(answer.evidence).toEqual([[2, 3]]);
  s.configure(owner, false, 25);
  await expect(
    s.request(owner, a.id, a.revision, "understanding", false, "detail"),
  ).resolves.toEqual(answer);
  expect(stub.wires.map((w) => w.text.format.name)).toEqual([
    "summary",
    "source_review",
  ]);
});

it("allows an explicit deeper request only with evidence, permission, budget and a fresh dispatch key", async () => {
  const a = deliver("roundup", [
    "By June Bell: The gates may close early.",
    "By Ada Kern: The canal usually stays open.",
    "By Tom Lane: Three ferries run on Fridays.",
  ]);
  const stub = fixtureTransport(() => {
    throw Error("connection interrupted");
  });
  const { s } = service(stub);
  const deeper = (svc: PrivateBeta) =>
    svc.request(owner, a.id, a.revision, "understanding", false, "detail");
  expect(() => deeper(s)).toThrow(/off/);
  s.configure(owner, true, 0, betaPolicy);
  expect(() => s.request(owner, a.id, a.revision, "understanding")).toThrow(
    /Brief brings together/,
  );
  await expect(deeper(s)).rejects.toMatchObject({ code: "budget" });
  s.configure(owner, true, 25, betaPolicy);
  const teaser = deliver("teaser", ["Will the ferries return?"]);
  expect(() =>
    s.request(
      owner,
      teaser.id,
      teaser.revision,
      "understanding",
      false,
      "detail",
    ),
  ).toThrow(/point/);
  const local = deliver("local", source, "Local processing only.");
  expect(() =>
    s.request(
      owner,
      local.id,
      local.revision,
      "understanding",
      false,
      "detail",
    ),
  ).toThrow(/external processor/);
  expect(stub.wires).toHaveLength(0);
  await expect(deeper(s)).rejects.toMatchObject({ code: "unsettled" });
  const held = s.settings(owner).reservedMicros;
  expect(held).toBeGreaterThan(0);
  s.configure(owner, false, 25);
  restart();
  const resumed = service(stub).s;
  expect(() => deeper(resumed)).toThrow(/off/);
  expect(resumed.settings(owner)).toMatchObject({
    enabled: false,
    capCents: 25,
    reservedMicros: held,
    estimatedMicros: 0,
  });
  resumed.configure(owner, true, 25, betaPolicy);
  await expect(deeper(resumed)).rejects.toMatchObject({ code: "unsettled" });
  expect(resumed.settings(owner).reservedMicros).toBe(held);
  expect(stub.wires).toHaveLength(1);
});

it("settles generation but skips review and repeat billing for a deeper draft repeating a cached Essence", async () => {
  const a = deliver("inlet");
  const stub = fixtureTransport((w) =>
    w.text.format.name === "source_review"
      ? soundReview(w)
      : groundedAnswer({ ...w, max_output_tokens: 1024 }),
  );
  const { s } = service(stub);
  s.configure(owner, true, 25, betaPolicy);
  await s.request(owner, a.id, a.revision, "essence");
  await expect(
    s.request(owner, a.id, a.revision, "understanding"),
  ).rejects.toMatchObject({ code: "depth_repeats" });
  restart();
  await expect(
    service(stub).s.request(owner, a.id, a.revision, "understanding"),
  ).rejects.toMatchObject({ code: "depth_repeats" });
  expect(stub.wires.map((w) => w.text.format.name)).toEqual([
    "summary",
    "source_review",
    "summary",
  ]);
});

it("keeps an interrupted generation stream reserved across restart and records only the phase and failure category", async () => {
  const a = deliver("stream");
  const stub = fixtureTransport(
    () =>
      new Response(
        'data: {"type":"response.output_text.delta","delta":"private draft"}\n\n',
        { headers: { "content-type": "text/event-stream" } },
      ),
  );
  const { s } = service(stub);
  s.configure(owner, true, 25, betaPolicy);
  await expect(
    s.request(owner, a.id, a.revision, "understanding"),
  ).rejects.toMatchObject({ code: "unsettled" });
  const hold = s.settings(owner).reservedMicros;
  expect(hold).toBeGreaterThan(0);
  expect(
    db.db.prepare("SELECT reason, depth, phase FROM ai_validations").get(),
  ).toEqual({
    reason: "provider_stream_ended",
    depth: "understanding",
    phase: "generate",
  });
  restart();
  const again = service(stub).s;
  await expect(
    again.request(owner, a.id, a.revision, "understanding"),
  ).rejects.toMatchObject({ code: "unsettled" });
  expect(again.settings(owner).reservedMicros).toBe(hold);
  expect(stub.wires).toHaveLength(1);
});

it.each([
  "evidence_quote_missing",
  "prose_quote_missing",
  "invalid_passage",
  "malformed_evidence",
] as const)(
  "retains and replays %s with its exact source across restart",
  async (kind) => {
    const a = deliver("fictional report");
    const { s, stub } = service(
      fixtureTransport((wire) => {
        const draft = groundedAnswer(wire),
          p = draft.answer.paragraphs[0];
        if (kind === "evidence_quote_missing")
          p.evidence[0].quote = "Two\u00a0gauges";
        if (kind === "prose_quote_missing")
          p.text = "The office said “already checked”.";
        if (kind === "invalid_passage") p.evidence[0].id = 77;
        if (kind === "malformed_evidence")
          Object.assign(p.evidence[0], { unexpected: true });
        return draft;
      }),
    );
    s.configure(owner, true, 25, betaPolicy);
    await expect(
      s.request(owner, a.id, a.revision, "brief"),
    ).rejects.toBeInstanceOf(Error);
    expect(stub.wires).toHaveLength(1);
    restart();
    const [row] = listDiagnostics(db);
    const record = inspectDiagnostic(db, Number(row.usage_id));
    const originalInput = JSON.parse(stub.wires[0].input);
    expect(record.request.input.passages).toEqual(originalInput.passages);
    expect(record).toMatchObject({
      articleId: a.id,
      revision: a.revision,
      response: { receipt: { reference: "resp_fixture_1", micros: 3248 } },
      ledger: { state: "settled", micros: 3248 },
      outcome: { detail: { kind, paragraph: 1 } },
    });
    expect(record.response!.final.raw).toContain("evidence");
    expect(JSON.stringify(record)).not.toContain("test-only");
    if (kind === "evidence_quote_missing") {
      expect(record.outcome.detail).toMatchObject({
        item: 1,
        passageIds: [1],
        quotation: "Two\u00a0gauges",
      });
      expect(record.comparison!.visibleQuotation).toBe("Two\\u{A0}gauges");
      expect(record.comparison!.passages![0].visibleText).toContain(
        "Two\\u{20}gauges",
      );
    }
    if (kind === "prose_quote_missing")
      expect(record.outcome.detail).toMatchObject({
        passageIds: [1, 2, 3],
        quotation: "already checked",
      });
    expect(replayDiagnostic(record)).toEqual(record.outcome);
    expect(db.db.prepare("SELECT * FROM ai_cache").all()).toHaveLength(0);
    expect(deleteDiagnostic(db, record.usageId)).toBe(1);
    expect(listDiagnostics(db)).toHaveLength(0);
    expect(db.db.prepare("SELECT state FROM ai_usage").get()!.state).toBe(
      "settled",
    );
  },
);

it.each(["preflight", "response", "outcome", "timeout"] as const)(
  "handles diagnostic write failure at %s without a duplicate charge",
  async (point) => {
    const a = deliver("office");
    const { s, stub } = service(
      fixtureTransport((w) => {
        if (point === "timeout") throw Error("fictional network interruption");
        return groundedAnswer(w);
      }),
    );
    s.configure(owner, true, 25, betaPolicy);
    const trigger =
      point === "preflight"
        ? "BEFORE INSERT"
        : point === "response"
          ? "BEFORE UPDATE OF response"
          : "BEFORE UPDATE OF outcome";
    const predicate =
      point === "outcome"
        ? "WHEN json_extract(NEW.outcome,'$.status')='mechanically_valid'"
        : "";
    db.db.exec(
      `CREATE TRIGGER fail_diagnostic ${trigger} ON beta_diagnostics ${predicate} BEGIN SELECT RAISE(ABORT,'fictional write failure'); END`,
    );
    await expect(
      s.request(owner, a.id, a.revision, "brief"),
    ).rejects.toMatchObject({ code: "diagnostic_storage" });
    expect(stub.wires).toHaveLength(point === "preflight" ? 0 : 1);
    db.db.exec("DROP TRIGGER fail_diagnostic");
    restart();
    const row = db.db.prepare("SELECT * FROM ai_usage").get();
    if (point === "preflight") {
      expect(row).toBeUndefined();
      return;
    }
    expect(row!.state).toBe(point === "timeout" ? "reserved" : "settled");
    if (point === "timeout") expect(row!.micros).toBeGreaterThan(3248);
    else expect(row!.micros).toBe(3248);
    const after = service();
    await expect(
      after.s.request(owner, a.id, a.revision, "brief"),
    ).rejects.toMatchObject({ code: "unsettled" });
    expect(after.stub.wires).toHaveLength(0);
    if (point === "outcome") {
      const record = inspectDiagnostic(db, Number(row!.id));
      expect(record.outcome.status).toBe("unreviewed");
      expect(replayDiagnostic(record)).toEqual({
        status: "mechanically_valid",
      });
    }
    expect(db.db.prepare("SELECT count(*) n FROM ai_cache").get()!.n).toBe(0);
  },
);

it.each(["quotation", "review", "success"] as const)(
  "shares the recorder with the one-use paused foreground runner: %s",
  async (mode) => {
    vi.stubEnv("READING_BOX_AI_CAP_CENTS", "25");
    try {
      const a = deliver("local target");
      const key = summaryCacheKey(
        owner,
        a.id,
        a.revision,
        db.article(owner, a.id),
        "understanding",
        betaEngine,
      );
      const { s, stub } = service(
        fixtureTransport((wire, i) => {
          if (wire.text.format.name === "source_review")
            return {
              ...soundReview(wire),
              faithful: mode === "review" ? "unsupported" : "supported",
            };
          const result = groundedAnswer(wire);
          if (mode === "quotation")
            result.answer.paragraphs[0].evidence[0].quote = "unmatched phrase";
          else if (i === 1) result.answer.paragraphs = [];
          return result;
        }),
      );
      const insert = db.db.prepare(
        "INSERT INTO ai_usage(id,key,owner,month,state,micros) VALUES(?,?,?,'2026-12',?,?)",
      );
      const receipt = db.db.prepare(
        "INSERT INTO ai_receipts(usage_id,engine,location,started) VALUES(?,?,'external',?)",
      );
      insert.run(24, "previous", owner, "settled", 24281);
      receipt.run(24, betaEngine, now);
      insert.run(25, key + "/generate", owner, "reserved", 18615);
      receipt.run(25, betaEngine, now);
      const edition = db.article(owner, a.id);
      const previousBrief = {
        engine: betaEngine,
        coverage: edition.coverage,
        revision: a.revision,
        depth: "brief",
        paragraphs: ["The inlet office recorded higher water."],
        evidence: [[1]],
      };
      const previousKey = summaryCacheKey(
        owner,
        a.id,
        a.revision,
        edition,
        "brief",
        betaEngine,
      );
      for (let i = 0; i < 19; i++)
        db.db
          .prepare("INSERT INTO ai_cache VALUES(?,?,?,?)")
          .run(
            i === 0 ? previousKey : "prior-" + i,
            a.id,
            a.revision,
            JSON.stringify(previousBrief),
          );
      const oldCache = () =>
        db.db
          .prepare("SELECT * FROM ai_cache WHERE key!=? ORDER BY key")
          .all(key);
      const before = oldCache();
      s.configure(owner, false, 25);
      // Upgrade an existing version-9 profile in place, with its actual cache
      // representation, original hold and paused settings populated.
      db.db.exec(
        "DROP TRIGGER purge_beta_diagnostics; DROP TABLE beta_diagnostics; PRAGMA user_version=9",
      );
      restart();
      const fresh = new PrivateBeta(db, { ...stub, now: () => now });
      const plan = fresh.foregroundPlan(owner, a.id, a.revision, 25);
      expect(plan.maximum).toBe(plan.generate + plan.repair + plan.review);
      expect(plan.review).toBe(56321);
      await expect(
        fresh.runForeground(owner, a.id, a.revision, 25, plan.maximum - 1),
      ).rejects.toThrow(/bound/);
      expect(stub.wires).toHaveLength(0);
      const attempt = fresh.runForeground(
        owner,
        a.id,
        a.revision,
        25,
        plan.maximum,
      );
      if (mode === "success")
        await expect(attempt).resolves.toMatchObject({
          depth: "understanding",
        });
      else
        await expect(attempt).rejects.toMatchObject({
          code: mode === "review" ? "unsupported_claim" : "unsupported_anchor",
        });
      expect(stub.wires).toHaveLength(mode === "quotation" ? 1 : 3);
      restart();
      const record = inspectDiagnostic(
        db,
        Number(listDiagnostics(db)[0].usage_id),
      );
      expect(replayDiagnostic(record)).toEqual(record.outcome);
      expect(record.outcome).toMatchObject(
        mode === "quotation"
          ? { detail: { kind: "evidence_quote_missing" } }
          : {
              status: "source_review",
              reason: mode === "review" ? "unsupported" : "supported",
            },
      );
      expect(db.db.prepare("SELECT count(*) n FROM ai_cache").get()!.n).toBe(
        mode === "success" ? 20 : 19,
      );
      expect(oldCache()).toEqual(before);
      expect(
        await service().s.request(owner, a.id, a.revision, "brief"),
      ).toEqual(previousBrief);
      expect(
        db.db.prepare("SELECT state,micros FROM ai_usage WHERE id=25").get(),
      ).toEqual({ state: "reserved", micros: 18615 });
      const after = service();
      expect(after.s.settings(owner)).toMatchObject({
        enabled: false,
        capCents: 25,
        reservedMicros: 18615,
      });
      await expect(
        after.s.runForeground(owner, a.id, a.revision, 25, plan.maximum),
      ).rejects.toThrow(/consumed/);
      expect(after.stub.wires).toHaveLength(0);
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

it("bounds private retention, expires records and removes diagnostics when the edition changes", async () => {
  const { s } = service();
  s.configure(owner, true, 500, betaPolicy);
  for (let i = 0; i < 7; i++) {
    const a = deliver("fiction " + i);
    await s.request(owner, a.id, a.revision, "brief");
  }
  const rows = listDiagnostics(db);
  expect(rows).toHaveLength(12);
  deliver("fiction 6", ["An edited edition now replaces the earlier account."]);
  expect(
    listDiagnostics(db).filter((row) => row.article_id === rows[0].article_id),
  ).toHaveLength(0);
  db.db.exec("UPDATE beta_diagnostics SET created=0");
  restart();
  expect(listDiagnostics(db)).toHaveLength(0);
  expect(db.db.prepare("SELECT count(*) n FROM ai_usage").get()!.n).toBe(14);
});

it("inspects and replays without a provider key in a separate local process and purges source after a no-retention change", async () => {
  const a = deliver("private inspection");
  const { s } = service(
    fixtureTransport((w) => {
      const answer = groundedAnswer(w);
      answer.answer.paragraphs[0].evidence[0].quote =
        "unmatched private quotation";
      return answer;
    }),
  );
  s.configure(owner, true, 25, betaPolicy);
  await expect(
    s.request(owner, a.id, a.revision, "brief"),
  ).rejects.toMatchObject({ code: "unsupported_anchor" });
  s.configure(owner, false, 25);
  const id = String(listDiagnostics(db)[0].usage_id);
  const run = (...args: string[]) => {
    const child = spawnSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "--experimental-sqlite",
        "service/diagnostic-cli.ts",
        ...args,
      ],
      {
        env: {
          ...process.env,
          READING_BOX_DATA_DIR: dir,
          OPENAI_API_KEY: "",
          GEMINI_API_KEY: "",
        },
        encoding: "utf8",
      },
    );
    expect(child.status, child.stderr).toBe(0);
    return JSON.parse(child.stdout);
  };
  expect(run("list")[0].kind).toBe("evidence_quote_missing");
  expect(run("inspect", id).comparison.passages[0].text).toBe(source[0]);
  const { stored, replayed } = run("replay", id);
  expect(stored).toEqual(replayed);
  db.applyPublisherTerms(
    new Map([["https://publisher.example.org", "no-retention"]]),
  );
  expect(listDiagnostics(db)).toHaveLength(0);
  expect(db.db.prepare("SELECT count(*) n FROM ai_cache").get()!.n).toBe(0);
  expect(
    db.db.prepare("SELECT state FROM ai_usage WHERE id=?").get(id)!.state,
  ).toBe("settled");
});

it("keeps the returned answer and safe receipt fields when the billing totals disagree", async () => {
  const a = deliver("receipt problem"),
    { s, stub } = service(
      fixtureTransport(async (w) => {
        const body = await recordedResponse(w, groundedAnswer(w), 1).json();
        body.usage.total_tokens = 42;
        body.usage.arbitrary_metadata = "exclude-this-field";
        return Response.json(body);
      }),
    );
  s.configure(owner, true, 25, betaPolicy);
  await expect(
    s.request(owner, a.id, a.revision, "brief"),
  ).rejects.toMatchObject({ code: "invalid_usage" });
  const record = inspectDiagnostic(db, Number(listDiagnostics(db)[0].usage_id));
  expect(record).toMatchObject({
    answer: { answer: { kind: "answered" } },
    response: { reported: { totalTokens: 42, reference: "resp_fixture_1" } },
    ledger: { state: "reserved" },
    outcome: { status: "unverified_receipt" },
  });
  expect(JSON.stringify(record)).not.toContain("exclude-this-field");
  expect(() => replayDiagnostic(record)).toThrow(/receipt/);
  await expect(
    s.request(owner, a.id, a.revision, "brief"),
  ).rejects.toMatchObject({ code: "unsettled" });
  expect(stub.wires).toHaveLength(1);
});
