import { fullDepths } from "../shared/reading-preferences.ts";
import { deliverUpdate } from "./ai/delivery.ts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Catalog } from "../service/catalog.ts";
import { parseFeed } from "../service/parser.ts";
import { LocalQwen } from "../service/local-qwen.ts";
import { EssenceQueue } from "../service/essence-queue.ts";
import {
  betaEngine,
  betaPolicy,
  qwenEngine,
  qwenEssenceEngine,
} from "../shared/summary.ts";
import { fixtureFeed, source } from "./ai/terra-fixture.ts";
import { localFixture, sound } from "./ai/qwen-fixture.ts";
import { summaryInput } from "../service/summary-provider.ts";
import { resolveEvidence } from "../service/qwen.ts";
import { summaryCacheKey } from "../service/summaries.ts";
let dir: string, db: Catalog, now: number;
const owner = "local";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rb-offline-local-"));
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

function setup() {
  const fixture = localFixture();
  const service = new LocalQwen(db, fixture.transport);
  const queue = new EssenceQueue(db, service, () => now);
  return { ...fixture, service, queue };
}
it("resolves exact source passages per sentence and rejects altered quotations, numbers, speakers and references", () => {
  const input = summaryInput(
    [
      "The harbour office reported a rise of 12% on Monday.",
      "A resident called the result uncertain.",
    ],
    "essence",
    "unverified",
  );
  const text = "The harbour office reported “a rise of 12%” on Monday.";
  const read = (text: string, ids = [1]) =>
    resolveEvidence(input, { point: { text, ids } });
  expect(read(text)).toMatchObject({ paragraphs: [text], evidence: [[1]] });
  expect(read("The central claim concerns water levels.")).toBeDefined();
  expect(read("He explicitly reported a rise of 12%.")).toBeDefined();
  expect(() => read("The mayor explicitly reported a rise of 12%.")).toThrow();
  expect(
    read(
      "A resident called the result uncertain, but the harbour office reported a rise.",
      [1, 2],
    ),
  ).toBeDefined();
  for (const change of [
    text.replace("rise", "drop"),
    text.replace("12%", "15%").replace(/[“”]/g, ""),
    "The mayor reported a rise of 12% on Monday.",
    "In the excerpt, readings rose on Monday.",
    "Two sentences. Another.",
  ])
    expect(() => read(change)).toThrow();
  for (const ids of [[0], [3], [2], [1, 1], [1, 2, 3], [1.5]])
    expect(() => read(text, ids)).toThrow();
  expect(() =>
    resolveEvidence(
      { ...input, depth: "brief" },
      {
        a_point: { text, ids: [2] },
        b_example: { text: "The rise was 12%.", ids: [1] },
        c_meaning: { text: "The resident was uncertain.", ids: [2] },
      },
    ),
  ).toThrow();
});
it("pauses by default, previews only new deliveries, leaves paid controls and existing cache alone, and persists opt-in", async () => {
  db.db
    .prepare("INSERT INTO beta_preferences VALUES(?,0,25,0,?,9)")
    .run(owner, betaPolicy);
  db.db.exec(
    "INSERT INTO ai_usage(key,owner,month,state,micros) VALUES ('prior-charge','local','2025-02','settled',1234),('prior-hold','local','2025-02','reserved',4321)",
  );
  const ledger = db.db.prepare("SELECT * FROM ai_usage ORDER BY id").all();
  const old = deliver("old");
  const { service, queue, calls } = setup();
  expect(service.settings(owner).enabled).toBe(false);
  expect(() => service.configure(owner, true, 25, betaPolicy)).toThrow();
  await expect(
    service.request(owner, old.id, old.revision, "brief"),
  ).rejects.toMatchObject({ code: "disabled" });
  service.configure(owner, true, 0, qwenEngine);
  await queue.tick();
  expect(calls).toEqual([]);
  const fresh = deliver("new");
  await Promise.all([queue.tick(), queue.tick()]);
  expect(calls).toEqual(["essence", "review"]);
  expect(queue.previews(owner, [fresh.id, old.id])).toMatchObject([
    {
      id: fresh.id,
      summary: { engine: qwenEssenceEngine, evidence: [[1, 2]] },
    },
  ]);
  await expect(
    service.request(owner, fresh.id, fresh.revision, "brief", false, "cached"),
  ).rejects.toMatchObject({ code: "cache_miss" });
  expect(calls).toHaveLength(2);
  const get = () => service.request(owner, fresh.id, fresh.revision, "brief");
  const [brief] = await Promise.all([get(), get()]);
  expect(brief.evidence).toEqual([[1, 2, 3]]);
  expect(calls).toEqual(["essence", "review", "brief", "review"]);
  restart();
  const later = setup();
  expect(later.service.settings(owner).enabled).toBe(true);
  await later.queue.tick();
  expect(later.calls).toEqual([]);
  expect(
    await later.service.request(
      owner,
      fresh.id,
      fresh.revision,
      "understanding",
      false,
      "detail",
    ),
  ).toMatchObject({
    evidence: [
      [1, 2],
      [1, 2],
      [2, 3],
    ],
  });
  later.service.configure(owner, false, 0, qwenEngine);
  expect(
    await later.service.request(owner, fresh.id, fresh.revision, "brief"),
  ).toEqual(brief);
  expect(later.calls).toEqual(["understanding", "review"]);
  expect(
    db.db
      .prepare("SELECT enabled,cap_cents,generation FROM beta_preferences")
      .get(),
  ).toMatchObject({ enabled: 0, cap_cents: 25, generation: 9 });
  expect(db.db.prepare("SELECT * FROM ai_usage ORDER BY id").all()).toEqual(
    ledger,
  );
});
it("keeps the editorial fields out of the review, inbox and cache", async () => {
  const a = deliver("local");
  const { service, packets, schemas } = setup();
  service.configure(owner, true, 0, qwenEngine);
  const s = await service.request(owner, a.id, a.revision, "essence");
  expect(s.engine).toBe(qwenEssenceEngine);
  expect(packets).toHaveLength(2);
  expect(schemas).toEqual([["text", "via"]]);
  expect(packets[1]).toMatchObject({
    claims: { s1: { text: s.paragraphs[0], ids: [1, 2] } },
  });
  expect(
    JSON.stringify([
      packets,
      s,
      db.db.prepare("SELECT result FROM ai_cache").all(),
    ]),
  ).not.toContain("Private editorial");
});
it("withholds a malformed outline before sending a sentence for review", async () => {
  const a = deliver("format");
  const { service, data, calls } = setup();
  service.configure(owner, true, 0, qwenEngine);
  data.outline = { a_focus: "missing second field" };
  await expect(
    service.request(owner, a.id, a.revision, "essence"),
  ).rejects.toMatchObject({ reason: "answer_shape" });
  expect(calls).toEqual(["essence"]);
});
it("keeps previous cached Essences separate without changing Brief or its cache", async () => {
  const a = deliver("previous");
  const { service, calls } = setup();
  const prior = {
    engine: qwenEngine,
    revision: a.revision,
    coverage: a.coverage,
    paragraphs: [source[0]],
    evidence: [[1]],
  };
  for (const depth of ["essence", "brief"] as const) {
    const key = summaryCacheKey(
      owner,
      a.id,
      a.revision,
      db.article(owner, a.id),
      depth,
      qwenEngine,
    );
    db.db
      .prepare("INSERT INTO ai_cache VALUES(?,?,?,?)")
      .run(key, a.id, a.revision, JSON.stringify({ ...prior, depth }));
  }
  const read = () => service.request(owner, a.id, a.revision, "essence");
  expect((await read()).engine).toBe(qwenEngine);
  service.configure(owner, true, 0, qwenEngine);
  expect(
    (await service.request(owner, a.id, a.revision, "essence", false, "cached"))
      .engine,
  ).toBe(qwenEngine);
  expect((await service.request(owner, a.id, a.revision, "brief")).engine).toBe(
    qwenEngine,
  );
  expect(calls).toEqual([]);
  expect((await read()).engine).toBe(qwenEssenceEngine);
  expect((await read()).engine).toBe(qwenEssenceEngine);
  expect(calls).toEqual(["essence", "review"]);
  expect(db.db.prepare("SELECT result FROM ai_cache").all()).toHaveLength(3);
});
const long =
  "The water readings recorded by the two gauges at the inlet on Monday were higher and one possible explanation for what these two instruments recorded at the inlet is the wind because the day on which the readings were taken was unusually windy.";
it("edits an overlong sentence once using only its original passages then reviews the exact result", async () => {
  const { service, data, packets, calls } = setup();
  const a = deliver("long");
  service.configure(owner, true, 0, qwenEngine);
  data.point.text = long;
  data.edit = {
    focus: "High readings",
    text: "Wind may explain Monday's higher readings.",
  };
  const result = await service.request(owner, a.id, a.revision, "essence");
  expect(calls).toEqual(["essence", "edit", "review"]);
  expect(packets[1]).toMatchObject({
    draft: long,
    passages: source.slice(0, 2).map((text, i) => ({ id: i + 1, text })),
  });
  expect(JSON.stringify(packets[1])).not.toContain(source[2]);
  expect(packets[2]).toMatchObject({
    claims: { s1: { text: result.paragraphs[0], ids: [1, 2] } },
  });
  expect(result.paragraphs).toEqual([
    "Wind may explain Monday's higher readings.",
  ]);
  expect(result.evidence).toEqual([[1, 2]]);
  expect(
    JSON.stringify(db.db.prepare("SELECT result FROM ai_cache").all()),
  ).not.toContain(long);
});
it.each([
  { text: long },
  { text: "The gauges rose by 42%." },
  { text: "The office said “flooding is certain”." },
  { text: "Readings rose.", via: [3] },
])("never accepts a broken edit or tries a second one %#", async (edit) => {
  const { service, data, calls } = setup();
  const a = deliver("edit");
  service.configure(owner, true, 0, qwenEngine);
  data.point.text = long;
  data.edit = { focus: "High readings", ...edit };
  await expect(
    service.request(owner, a.id, a.revision, "essence"),
  ).rejects.toThrow();
  expect(calls).toEqual(["essence", "edit"]);
  expect(db.db.prepare("SELECT * FROM ai_cache").all()).toHaveLength(0);
});
it.each([
  long.replace("higher", "42% higher"),
  long.replace("higher", "“definitely higher”"),
  long.replace("Monday", "Monday [7]"),
  long.replace("inlet", "inlet " + "very ".repeat(50)),
])("blocks unsafe or excessive drafts before shortening %#", async (text) => {
  const { service, data, calls } = setup();
  const a = deliver("blocked");
  service.configure(owner, true, 0, qwenEngine);
  data.point.text = text;
  await expect(
    service.request(owner, a.id, a.revision, "essence"),
  ).rejects.toThrow();
  expect(calls).toEqual(["essence"]);
});
it("reuses a saved beta reading without routing to a provider", async () => {
  const a = deliver("saved");
  const key = summaryCacheKey(
    owner,
    a.id,
    a.revision,
    db.article(owner, a.id),
    "essence",
    betaEngine,
  );
  const earlier = {
    engine: betaEngine,
    revision: a.revision,
    coverage: a.coverage,
    depth: "essence",
    paragraphs: [source[0]],
    evidence: [[1]],
  };
  db.db
    .prepare("INSERT INTO ai_cache VALUES(?,?,?,?)")
    .run(key, a.id, a.revision, JSON.stringify(earlier));
  const { service, calls } = setup();
  service.configure(owner, true, 0, qwenEngine);
  expect(await service.request(owner, a.id, a.revision, "essence")).toEqual(
    earlier,
  );
  expect(calls).toHaveLength(0);
});
it("does not send blocked text or accept a remote or changed tag", async () => {
  const { service, calls, data } = setup();
  service.configure(owner, true, 0, qwenEngine);
  const block = deliver("prohibited", source, "No AI inference");
  await expect(
    service.request(owner, block.id, block.revision, "essence"),
  ).rejects.toMatchObject({ code: "ineligible" });
  const ok = deliver("ok");
  const run = () => service.request(owner, ok.id, ok.revision, "essence");
  data.remote = true;
  await expect(run()).rejects.toMatchObject({ code: "provider_setup" });
  data.remote = false;
  data.digest = "different";
  await expect(run()).rejects.toMatchObject({ code: "provider_setup" });
  expect(calls).toEqual([]);
});
it.each([
  { ...sound, overall: "uncertain" },
  { ...sound, s1: "unsupported" },
  { ...sound, s1_p2: "unsupported" },
  { overall: "supported" },
  { ...sound, s2: "supported" },
])("withholds incomplete or adverse reviews %j", async (review) => {
  const { service, data } = setup();
  service.configure(owner, true, 0, qwenEngine);
  const a = deliver("draft");
  data.review = review;
  await expect(
    service.request(owner, a.id, a.revision, "essence"),
  ).rejects.toThrow();
  expect(db.db.prepare("SELECT * FROM ai_cache").all()).toHaveLength(0);
});
it.each(["pause", "change"])(
  "checks permission again before review after %s",
  async (action) => {
    const { service, calls, data } = setup();
    service.configure(owner, true, 0, qwenEngine);
    const a = deliver("changing");
    data.change = () => {
      if (action === "pause") service.configure(owner, false, 0, qwenEngine);
      else deliver("changing", ["A corrected report.", ...source]);
    };
    await expect(
      service.request(owner, a.id, a.revision, "essence"),
    ).rejects.toThrow();
    expect(calls).toEqual(["essence"]);
    expect(db.db.prepare("SELECT * FROM ai_cache").all()).toHaveLength(0);
  },
);

it("resumes a local delivery after an Ollama outage and restart, without backfilling paused items", async () => {
  const { service, queue } = setup();
  service.configure(owner, true, 0, qwenEngine);
  const old = deliver("existing");
  service.configure(owner, false, 0, qwenEngine);
  const paused = deliver("while paused");
  service.configure(owner, true, 0, qwenEngine);
  await queue.tick();
  expect(queue.previews(owner, [old.id, paused.id])).toEqual([]);
  const revised = deliver(
    "existing",
    [...source, "This is the revised station report."],
    "No external AI",
  );
  expect(db.article(owner, revised.id).permissions).toMatchObject({
    externalAI: false,
    summarise: true,
  });
  let contacts = 0;
  const offline = new LocalQwen(db, async () => {
    contacts++;
    throw Error("Ollama offline");
  });
  const disconnected = new EssenceQueue(db, offline, () => now);
  await disconnected.tick();
  await disconnected.tick();
  expect(contacts).toBe(1);
  expect(
    db.db
      .prepare("SELECT lease FROM essence_jobs WHERE article_id=?")
      .get(revised.id)?.lease,
  ).toBeNull();
  restart();
  now += 31000;
  const resumed = setup();
  await resumed.queue.tick();
  await resumed.queue.tick();
  expect(resumed.calls).toEqual(["essence", "review"]);
  expect(resumed.queue.previews(owner, [paused.id, revised.id])).toMatchObject([
    { id: revised.id, summary: { revision: revised.revision } },
  ]);
});

it("discards a late review after the operation deadline and lets the next queued delivery progress", async () => {
  const deadline = new AbortController();
  const timer = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValueOnce(deadline.signal);
  const fixture = localFixture();
  const service = new LocalQwen(db, async (url, init) => {
    const res = await fixture.transport(url, init);
    if (fixture.calls.length === 2)
      deadline.abort(new DOMException("Timed out", "TimeoutError"));
    return res;
  });
  const queue = new EssenceQueue(db, service, () => now);
  service.configure(owner, true, 0, qwenEngine);
  const first = deliver("first");
  const latest = deliver("latest");
  try {
    await queue.tick();
    expect(timer).toHaveBeenCalledWith(180000);
  } finally {
    timer.mockRestore();
  }
  expect(queue.previews(owner, [latest.id])).toEqual([]);
  expect(db.db.prepare("SELECT * FROM ai_cache").all()).toHaveLength(0);
  await queue.tick();
  expect(queue.previews(owner, [first.id])).toHaveLength(1);
  now += 31000;
  await queue.tick();
  expect(queue.previews(owner, [latest.id])).toHaveLength(1);
});

it("gives the foreground priority, drops a late background draft and resumes the interrupted job", async () => {
  const fixture = localFixture();
  let unblock!: () => void;
  const stalled = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  let started!: (signal: AbortSignal) => void;
  const entered = new Promise<AbortSignal>((resolve) => {
    started = resolve;
  });
  const service = new LocalQwen(db, async (url, init) => {
    const response = await fixture.transport(url, init);
    if (fixture.calls.length === 1) {
      started(init!.signal!);
      await stalled;
    }
    return response;
  });
  const queue = new EssenceQueue(db, service, () => now);
  const old = deliver("reader");
  service.configure(owner, true, 0, qwenEngine);
  const incoming = deliver("new");
  const work = queue.tick();
  const signal = await entered;
  const brief = service.request(owner, old.id, old.revision, "brief");
  expect(signal.aborted).toBe(true);
  await work;
  expect(queue.previews(owner, [incoming.id])).toEqual([]);
  unblock();
  expect((await brief).depth).toBe("brief");
  expect(fixture.calls).toEqual(["essence", "brief", "review"]);
  now += 31000;
  await queue.tick();
  expect(queue.previews(owner, [incoming.id])).toHaveLength(1);
  expect(fixture.calls).toEqual([
    "essence",
    "brief",
    "review",
    "essence",
    "review",
  ]);
});

it("shares an in-flight Essence with the reader and keeps the other delivery queued while a reader waits", async () => {
  const { service, calls, queue } = setup();
  service.configure(owner, true, 0, qwenEngine);
  deliver("first");
  const a = deliver("second");
  const work = queue.tick();
  const reading = service.request(owner, a.id, a.revision, "essence");
  const brief = service.request(owner, a.id, a.revision, "brief");
  await Promise.all([work, reading, brief]);
  expect(calls.filter((c) => c === "essence")).toHaveLength(1);
  expect(queue.previews(owner, [a.id])).toHaveLength(1);
  const deeper = service.request(
    owner,
    a.id,
    a.revision,
    "understanding",
    false,
    "detail",
  );
  await queue.tick();
  await deeper;
  expect(calls.filter((c) => c === "essence")).toHaveLength(1);
  await queue.tick();
  expect(calls.filter((c) => c === "essence")).toHaveLength(2);
});

it("rejects an over-limit source intact, then continues with a smaller delivery", async () => {
  const { service, queue, calls, packets } = setup();
  service.configure(owner, true, 0, qwenEngine);
  const smaller = deliver("small");
  const huge = deliver("large", [
    ...source,
    "A measurement of water level. ".repeat(1600),
  ]);
  expect(
    db.article(owner, huge.id).paragraphs.join(" ").length,
  ).toBeGreaterThan(40000);
  await queue.tick();
  expect(calls).toEqual([]);
  expect(
    db.db
      .prepare("SELECT reason,lease FROM essence_jobs WHERE article_id=?")
      .get(huge.id),
  ).toMatchObject({ reason: "source_limit", lease: null });
  await queue.tick();
  expect(queue.previews(owner, [smaller.id, huge.id]).map((r) => r.id)).toEqual(
    [smaller.id],
  );
  expect(packets[0]).toMatchObject({
    passages: source.map((text, i) => ({ text, id: i + 1 })),
  });
});
it.each([
  { truncated: true },
  { prompt_eval_count: 16384 - 420 },
  { done: false },
  { done_reason: "length" },
])(
  "never stores a draft after an incomplete or over-context final review %#",
  async (change) => {
    const fixture = localFixture();
    const service = new LocalQwen(db, async (url, init) => {
      const reply = await fixture.transport(url, init);
      return fixture.calls.length === 2
        ? Response.json({ ...(await reply.json()), ...change })
        : reply;
    });
    const a = deliver("review");
    service.configure(owner, true, 0, qwenEngine);
    await expect(
      service.request(owner, a.id, a.revision, "essence"),
    ).rejects.toThrow();
    expect(fixture.calls).toEqual(["essence", "review"]);
    expect(db.db.prepare("SELECT * FROM ai_cache").all()).toHaveLength(0);
  },
);

it("drops a returned review when local processing permission is withdrawn in flight", async () => {
  const fixture = localFixture();
  const service = new LocalQwen(db, async (url, init) => {
    const reply = await fixture.transport(url, init);
    if (fixture.calls.length === 2)
      deliver("permission", source, "No AI inference");
    return reply;
  });
  service.configure(owner, true, 0, qwenEngine);
  const a = deliver("permission");
  await expect(
    service.request(owner, a.id, a.revision, "brief"),
  ).rejects.toMatchObject({ code: "edition_changed" });
  expect(fixture.calls).toEqual(["brief", "review"]);
  expect(db.db.prepare("SELECT * FROM ai_cache").all()).toHaveLength(0);
});

it("releases the lease on shutdown even if the local transport stalls", async () => {
  const service = new LocalQwen(db, async () => new Promise<never>(() => {}));
  const queue = new EssenceQueue(db, service, () => now);
  service.configure(owner, true, 0, qwenEngine);
  const a = deliver("shutdown");
  const started = queue.tick();
  await queue.stop();
  await started;
  expect(service.availableForBackground).toBe(true);
  expect(
    db.db
      .prepare("SELECT lease,reason FROM essence_jobs WHERE article_id=?")
      .get(a.id),
  ).toMatchObject({ lease: null, reason: "cancelled" });
  restart();
  now += 31000;
  const after = setup();
  await after.queue.tick();
  expect(after.queue.previews(owner, [a.id])).toHaveLength(1);
});

it("rechecks model identity before sending the review and never routes local-only text externally", async () => {
  const fixture = localFixture();
  const urls: string[] = [];
  const service = new LocalQwen(db, async (url, init) => {
    urls.push(String(url));
    return fixture.transport(url, init);
  });
  service.configure(owner, true, 0, qwenEngine);
  const a = deliver("local only", source, "Local processing only");
  fixture.data.change = () => {
    fixture.data.digest = "replaced";
  };
  await expect(
    service.request(owner, a.id, a.revision, "brief"),
  ).rejects.toMatchObject({ code: "provider_setup" });
  expect(urls).toEqual(
    ["tags", "show", "chat", "tags"].map(
      (path) => "http://127.0.0.1:11434/api/" + path,
    ),
  );
  expect(db.db.prepare("SELECT * FROM ai_cache").all()).toEqual([]);
  expect(db.db.prepare("SELECT * FROM ai_usage").all()).toEqual([]);
});
