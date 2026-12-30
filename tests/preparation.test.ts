import { deliverUpdate } from "./ai/delivery.ts";
import { it, beforeEach, afterEach, expect } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { Catalog } from "../service/catalog.ts";
import { Summaries } from "../service/summaries.ts";
import { EssenceQueue } from "../service/essence-queue.ts";
import { LocalQwen } from "../service/local-qwen.ts";
import { parseFeed } from "../service/parser.ts";
import { essenceIndex } from "../service/essence-index.ts";
import { essenceInventory } from "../service/essence-inventory.ts";
import { leaseTime, stopped, used } from "../service/preparation-store.ts";
import { feedApp } from "../service/app.ts";
import { ReadingSync } from "../service/reading-sync.ts";
import { preparationDefaults, type Demand } from "../shared/preparation.ts";
import { qwenEngine } from "../shared/summary.ts";
import { localFixture } from "./ai/qwen-fixture.ts";
import { fixtureFeed, source } from "./ai/terra-fixture.ts";
import { privateUses } from "../service/private-policy.ts";
import { example, rss } from "./feeds/publisher.ts";

const owner = "local";
let folder: string, db: Catalog, now: number, view: string;
const path = () => join(folder, "feeds.sqlite");
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "reading-window-"));
  db = new Catalog(path());
  now = Date.UTC(2026, 6, 8, 12);
  view = randomUUID();
});
afterEach(() => {
  db.close();
  rmSync(folder, { recursive: true, force: true });
});
function restart() {
  db.close();
  db = new Catalog(path());
}
function deliver(
  count: number,
  start = 0,
  text = source,
  rights = "",
  initial = false,
) {
  const items = Array.from({ length: count }, (_, i) => {
    const n = start + i;
    return `<item><guid>inlet${n}</guid><title>Inlet report ${n}</title><link>/inlet${n}</link><author>June Bell</author>${initial ? "<pubDate>Fri, 11 Jan 2019 12:00:00 GMT</pubDate>" : ""}<description><![CDATA[${text.map((t) => "<p>" + t + "</p>").join("")}]]></description></item>`;
  }).join("");
  const edition = {
    url: example,
    aliases: [example],
    etag: null,
    modified: null,
    freshness: null,
    noStore: false,
    parsed: parseFeed(
      rss(items, rights ? "<copyright>" + rights + "</copyright>" : ""),
      example,
    ),
  };
  if (initial && !db.find(owner, example)) db.subscribe(owner, edition, now, 0);
  else deliverUpdate(db, owner, edition, now);
  const rows = db.db.prepare(
    "SELECT id,revision FROM articles WHERE json_extract(metadata,'$.title')=?",
  );
  return Array.from(
    { length: count },
    (_, i) =>
      rows.get("Inlet report " + (i + start)) as {
        id: string;
        revision: string;
      },
  );
}
const work = (transport?: typeof fetch) => {
  const fixture = localFixture();
  const ai = new LocalQwen(db, transport ?? fixture.transport);
  const queue = new EssenceQueue(db, ai, () => now),
    prep = queue.preparation!;
  return {
    ...fixture,
    ai,
    queue,
    prep,
    enable: () => ai.configure(owner, true, 0, qwenEngine),
  };
};
const history = { ...preparationDefaults, history: true };
const demand = (editions: Demand["editions"], extend = false) => ({
  view,
  editions,
  extend,
});
const inspect = () => essenceInventory(db.db, owner, now);
const run = async (queue: EssenceQueue, n: number) => {
  for (let i = 0; i < n; i++) await queue.tick();
};
it("covers the first 50 eligible unread editions in reading order, counts cache hits and then only 25 more", async () => {
  const entries = deliver(90).reverse();
  const reading = new ReadingSync(db);
  const { prep, enable, ai, queue, calls } = work();
  enable();
  await expect(prep.demand(owner, demand(entries))).resolves.toEqual({
    positions: [],
  });
  await queue.tick();
  expect(calls).toHaveLength(0);
  reading.exchange(owner, {
    cursor: 0,
    updates: [
      {
        articleId: entries[0].id,
        edit: {
          field: "progress",
          opened: true,
          publisherOpened: false,
          clock: 1,
          op: randomUUID(),
          at: now,
        },
      },
    ],
  });
  await ai.request(owner, entries[1].id, entries[1].revision, "essence");
  prep.configure(owner, history);
  expect((await prep.demand(owner, demand(entries))).positions).toEqual(
    Array.from({ length: 50 }, (_, i) => i + 1),
  );
  await queue.tick();
  expect(queue.previews(owner, [entries[2].id])).toHaveLength(1);
  await run(queue, 55);
  expect(calls).toHaveLength(100);
  expect((await inspect()).status).toMatchObject({
    accepted: 50,
    queued: 0,
    eligibleMissing: 40,
  });
  expect(
    (await prep.demand(owner, demand(entries.slice(51), true))).positions,
  ).toHaveLength(25);
  await run(queue, 31);
  expect(calls).toHaveLength(150);
  expect((await inspect()).status.accepted).toBe(75);
  expect(calls.every((c) => c === "essence" || c === "review")).toBe(true);
});
it("bounds overlapping readers and gives new deliveries priority, then expires idle work after restart", async () => {
  const articles = deliver(15);
  const { prep, enable, queue } = work();
  enable();
  prep.configure(owner, { ...history, initial: 4, batch: 2 });
  await Promise.all([
    prep.demand(owner, demand(articles)),
    prep.demand(owner, { ...demand(articles), view: randomUUID() }),
  ]);
  expect((await inspect()).status.queued).toBe(4);
  now += 31000;
  const [fresh] = deliver(1, 30);
  await queue.tick();
  expect(queue.previews(owner, [fresh.id])).toHaveLength(1);
  await queue.tick();
  expect(queue.previews(owner, [articles[0].id])).toHaveLength(1);
  for (let i = 0; i < 10; i++) {
    now += 1;
    await prep.demand(owner, {
      ...demand(articles.slice(i)),
      view: randomUUID(),
    });
  }
  expect((await inspect()).status.queued).toBeLessThanOrEqual(6);
  restart();
  const resumed = work();
  await resumed.queue.tick();
  expect(resumed.calls).toEqual(["essence", "review"]);
  now += 16 * 60000;
  await run(resumed.queue, 6);
  expect(resumed.calls).toHaveLength(2);
  expect((await inspect()).status.queued).toBe(0);
}, 15000);
it("charges actual generation, shortening, source review and failed attempts but no queue delay or foreground work", async () => {
  const fake = localFixture();
  const { prep, enable, queue, ai } = work(async (url, init) => {
    const r = await fake.transport(url, init);
    if (String(url).endsWith("/chat")) now += 10000;
    return r;
  });
  enable();
  prep.configure(owner, { ...history, minutes: 1 });
  const rows = deliver(3);
  fake.data.point.text =
    "The water readings recorded by the two gauges at the inlet on Monday were higher and one possible explanation for what these two instruments recorded at the inlet is the wind because the day on which the readings were taken was unusually windy.";
  fake.data.edit = {
    focus: "High readings",
    text: "Wind may explain Monday's higher readings.",
  };
  now += 600000;
  await queue.tick();
  expect(fake.calls).toEqual(["essence", "edit", "review"]);
  expect(used(db.db, now)).toBe(30000);
  fake.data.review = { overall: "uncertain" };
  now += 50000;
  await queue.tick();
  const inventory = await inspect();
  expect(inventory.measured).toMatchObject({
    attempts: 2,
    meanGenerationMs: 10000,
    meanReviewMs: 10000,
    meanShortenMs: 10000,
  });
  expect(inventory.status).toMatchObject({
    spentMs: 60000,
    remainingMs: 0,
    failed: 0,
    queued: 2,
  });
  expect(inventory.missing.daily_allowance).toBe(2);
  expect(inventory.status.estimatedMs).toBeUndefined();
  const before = fake.calls.length;
  await queue.tick();
  expect(fake.calls).toHaveLength(before);
  fake.data.review = undefined;
  await ai.request(owner, rows[0].id, rows[0].revision, "brief");
  expect(fake.calls.slice(-2)).toEqual(["brief", "review"]);
  expect(used(db.db, now)).toBe(60000);
  prep.configure(owner, { ...history, paused: true, minutes: 1 });
  restart();
  const resumed = work();
  resumed.prep.configure(owner, { ...history, minutes: 1 });
  await resumed.queue.tick();
  expect(resumed.calls).toEqual([]);
  now += 86400000;
  await resumed.queue.tick();
  expect(resumed.calls).toEqual(["essence", "review"]);
});
it("counts failed verification, does not retry an unchanged refusal and releases the next revision", async () => {
  const model = localFixture();
  const { prep, enable, queue } = work(async (url, init) => {
    const r = await model.transport(url, init);
    if (String(url).endsWith("/chat")) now += 1700;
    return r;
  });
  const rows = deliver(1);
  enable();
  prep.configure(owner, history);
  model.data.review = { overall: "uncertain" };
  await prep.demand(owner, demand(rows));
  await queue.tick();
  expect((await inspect()).status).toMatchObject({
    failed: 1,
    spentMs: 3400,
    accepted: 0,
  });
  for (let i = 0; i < 3; i++) {
    now += 86400000;
    expect((await prep.demand(owner, demand(rows))).positions).toEqual([]);
    await queue.tick();
  }
  expect(model.calls).toHaveLength(2);
  model.data.review = undefined;
  deliver(1, 0, [...source, "A second observation is pending."]);
  await queue.tick();
  expect((await inspect()).status).toMatchObject({ failed: 0, accepted: 1 });
});
it("backs off temporary Ollama failures, stops after four tries across restarts and leaves explicit reading usable", async () => {
  let count = 0;
  const offline = async () => {
    count++;
    throw Error("Ollama stopped");
  };
  const w = work(offline);
  w.enable();
  const [a] = deliver(1);
  for (const seconds of [30, 60, 120, 240]) {
    const { queue } = work(offline);
    await queue.tick();
    now += seconds * 1000 - 1;
    await queue.tick();
    now++;
    restart();
  }
  await work(offline).queue.tick();
  expect(count).toBe(4);
  expect(
    db.db.prepare("SELECT attempts,due,lease FROM essence_jobs").get(),
  ).toEqual({ attempts: 4, due: stopped, lease: null });
  const reader = work();
  expect(
    (await reader.ai.request(owner, a.id, a.revision, "essence")).depth,
  ).toEqual("essence");
  expect(reader.calls).toEqual(["essence", "review"]);
  expect((await inspect()).status).toMatchObject({ failed: 0, accepted: 1 });
});
it("cancels background processing on pause, retains its elapsed time and refuses late output", async () => {
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const fake = localFixture();
  const { prep, enable, queue } = work(async (url, init) => {
    const res = await fake.transport(url, init);
    if (fake.calls.length === 1) {
      entered.resolve();
      await release.promise;
    }
    return res;
  });
  enable();
  const [a] = deliver(1);
  const pending = queue.tick();
  await entered.promise;
  now += 2300;
  expect((await inspect()).status.processing).toBe(1);
  prep.configure(owner, { ...history, paused: true });
  await pending;
  release.resolve();
  now += 40000;
  await queue.tick();
  expect(used(db.db, now)).toBe(2300);
  expect(queue.previews(owner, [a.id])).toHaveLength(0);
  expect(fake.calls).toEqual(["essence"]);
  prep.configure(owner, history);
  await queue.tick();
  expect(queue.previews(owner, [a.id])).toHaveLength(1);
});
it("stops history while out of schedule, unopened demand cannot survive a newer edition or rights loss", async () => {
  const [a, b] = deliver(2);
  const { prep, enable, queue, calls } = work();
  enable();
  const start = (new Date(now).getHours() + 1) % 24;
  prep.configure(owner, {
    ...history,
    hours: { start, end: (start + 1) % 24 },
  });
  expect(prep.hint(owner).active).toBe(false);
  now += 3600000;
  expect(prep.hint(owner).active).toBe(true);
  await prep.demand(owner, demand([a, b]));
  now += 35000;
  deliver(2, 0, source, "No AI inference");
  expect((await prep.demand(owner, demand([a, b]))).positions).toEqual([]);
  await run(queue, 4);
  expect(calls).toEqual([]);
  expect((await inspect()).status.excluded.permission).toBe(2);
});
it("uses a single durable worker lease and recovers after an interruption without billing downtime", async () => {
  const w = work();
  w.enable();
  deliver(2);
  db.db
    .prepare("INSERT INTO preparation_worker VALUES(1,?,'stale',?)")
    .run(owner, now + leaseTime);
  db.db
    .prepare(
      "UPDATE essence_jobs SET lease='stale',due=? WHERE article_id=(SELECT article_id FROM essence_jobs LIMIT 1)",
    )
    .run(now + leaseTime);
  db.db
    .prepare("INSERT INTO preparation_days VALUES(?,?)")
    .run(Math.floor(now / 86400000), 7100);
  restart();
  const a = work(),
    b = work();
  await a.queue.tick();
  expect(a.calls).toEqual([]);
  now += leaseTime;
  await Promise.all([a.queue.tick(), b.queue.tick()]);
  expect([...a.calls, ...b.calls]).toEqual(["essence", "review"]);
  await b.queue.tick();
  expect((await inspect()).status).toMatchObject({
    accepted: 2,
    spentMs: 7100,
  });
});
it("excludes backlog cohorts and partial days and reads current edition availability with a read-only connection", async () => {
  const [a, b] = deliver(2, 0, source, "", true);
  const { prep, enable, ai } = work();
  enable();
  prep.configure(owner, { ...history, fresh: false });
  await ai.request(owner, a.id, a.revision, "essence");
  await ai.request(owner, b.id, b.revision, "brief");
  now += 86400000;
  deliver(1, 3, ["What might the gauges tell us?"]);
  now += 86400000;
  deliver(1, 4, [...source, "Weather conditions. ".repeat(2600)]);
  now += 86400000;
  deliver(1, 5);
  now += 86400000;
  const ro = new DatabaseSync(path(), { readOnly: true });
  try {
    const before = ro.prepare("PRAGMA data_version").get();
    const x = await essenceInventory(ro, owner, now, [
      "Inlet report 3",
      "Inlet report 0",
      "unmatched",
    ]);
    expect(x.status).toMatchObject({
      total: 5,
      accepted: 1,
      eligibleMissing: 2,
      excluded: { length: 1, evidence: 1 },
    });
    expect(x.arrivals).toMatchObject({
      fullDays: 3,
      excludedInitial: 2,
      perDay: 1,
      eligiblePerDay: 0.33,
    });
    expect(x.measured).toBeNull();
    expect(x.matches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ match: 1, reason: "evidence" }),
        expect.objectContaining({ match: 2, reason: "accepted" }),
      ]),
    );
    expect(JSON.stringify(x)).not.toContain("Inlet report");
    expect(ro.prepare("PRAGMA data_version").get()).toEqual(before);
  } finally {
    ro.close();
  }
});
it("runs the offline diagnostic on a previous release without migrations or disclosing titles", () => {
  deliver(2);
  const run = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "service/essence-report.ts", "--match"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        READING_BOX_PROFILE: owner,
        READING_BOX_DATA_DIR: folder,
      },
      input: "Inlet report 0\nunknown term\n\n",
    },
  );
  expect(run.status, run.stderr).toBe(0);
  expect(run.stdout).not.toContain("Inlet report 0");
  expect(JSON.parse(run.stdout)).toMatchObject({
    titleMatches: [1, 0],
    status: { total: 2, eligible: 2, accepted: 0 },
  });
  expect(
    db.db
      .prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'preparation_%'")
      .all(),
  ).toEqual([]);
});
it("requires authentication and rejects unsupported settings, foreign editions and unbounded or malformed input", async () => {
  const [a] = deliver(1);
  const { app } = feedApp(db, {
    localQwen: { transport: localFixture().transport },
    now: () => now,
  });
  const headers = { authorization: "Bearer " + db.credential(owner) };
  const post = (payload: object, suffix = "") =>
    app.inject({
      method: "POST",
      headers,
      url: "/api/preparation" + suffix,
      payload: suffix
        ? payload
        : { options: payload, expected: preparationDefaults },
    });
  try {
    expect((await app.inject({ url: "/api/preparation" })).statusCode).toEqual(
      401,
    );
    expect((await post({ ...history, minutes: 0 })).statusCode).toBe(400);
    expect((await post({ ...history, batch: 51 })).statusCode).toBe(400);
    expect(
      (await post({ ...history, hours: { start: 9, end: 9 } })).statusCode,
    ).toBe(400);
    expect((await post({ ...history, model: "external" })).statusCode).toBe(
      400,
    );
    expect((await post(history)).statusCode).toBe(200);
    expect(
      (await post({ ...preparationDefaults, paused: true })).statusCode,
    ).toBe(409);
    expect(
      (await app.inject({ url: "/api/preparation", headers })).json().options,
    ).toEqual(history);
    expect((await post(demand([a]), "/window")).json().positions).toEqual([]);
    new LocalQwen(db).configure(owner, true, 0, qwenEngine);
    expect((await post(demand(Array(241).fill(a)), "/window")).statusCode).toBe(
      400,
    );
    expect(
      (await post({ ...demand([a]), search: "sensitive" }, "/window"))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await post(demand([{ ...a, id: randomUUID() }, a, a]), "/window")
      ).json(),
    ).toEqual({ positions: [1] });
    expect(
      (await app.inject({ url: "/api/preparation", headers })).json(),
    ).toMatchObject({ queued: 1, total: 1 });
    expect(
      (
        await app.inject({
          url: "/api/preparation",
          headers: { authorization: "Bearer " + db.credential("other") },
        })
      ).json().total,
    ).toBe(0);
  } finally {
    await app.close();
    db = new Catalog(path());
  }
});

it("reuses a foreground join when background time runs out and does not retry an explicit refusal automatically", async () => {
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const model = localFixture();
  const { ai, enable, queue, prep } = work(async (url, init) => {
    const r = await model.transport(url, init);
    if (model.calls.length === 1) {
      entered.resolve();
      await release.promise;
    }
    return r;
  });
  enable();
  prep.configure(owner, { ...history, minutes: 1 });
  const [a] = deliver(1);
  const tick = queue.tick();
  await entered.promise;
  now += 56000;
  const explicit = ai.request(owner, a.id, a.revision, "essence");
  now += 10000;
  release.resolve();
  expect((await explicit).depth).toBe("essence");
  await tick;
  expect(model.calls).toEqual(["essence", "review"]);
  expect(used(db.db, now)).toBe(56000);
  model.data.review = { overall: "uncertain" };
  const [b] = deliver(1, 2);
  await expect(
    ai.request(owner, b.id, b.revision, "essence"),
  ).rejects.toBeInstanceOf(Error);
  await queue.tick();
  expect((await inspect()).status.failed).toBe(1);
  expect(model.calls).toHaveLength(4);
  expect(used(db.db, now)).toBe(56000);
});

it("cancels an obsolete history view, but not work still needed by an overlapping reader", async () => {
  const articles = deliver(5);
  const model = localFixture();
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const { enable, queue, prep } = work(async (url, init) => {
    const r = await model.transport(url, init);
    if (model.calls.length === 1) {
      entered.resolve();
      await release.promise;
    }
    return r;
  });
  enable();
  prep.configure(owner, { ...history, initial: 1, batch: 1 });
  await prep.demand(owner, demand(articles));
  const tick = queue.tick();
  await entered.promise;
  await prep.demand(owner, demand(articles.slice(1)));
  release.resolve();
  await tick;
  expect(model.calls).toEqual(["essence"]);
  await prep.demand(owner, {
    ...demand(articles.slice(1)),
    view: randomUUID(),
  });
  await prep.demand(owner, demand([]));
  await queue.tick();
  expect(
    queue
      .previews(
        owner,
        articles.map((a) => a.id),
      )
      .map((a) => a.id),
  ).toEqual([articles[1].id]);
});

it("an obsolete yielding search cannot put work back after replacement, cancellation, or a new opt-in", async () => {
  const entries = deliver(15);
  const { prep, enable, ai, queue, calls } = work();
  enable();
  prep.configure(owner, history);
  for (const change of ["replace", "cancel", "configure", "opt-in"]) {
    const earlier = prep.demand(owner, demand(entries.slice(0, 12)));
    if (change === "replace")
      await prep.demand(owner, demand(entries.slice(-3)));
    if (change === "cancel") await prep.demand(owner, demand([]));
    if (change === "configure") {
      prep.configure(owner, preparationDefaults);
      prep.configure(owner, history);
    }
    if (change === "opt-in") {
      ai.configure(owner, false, 0, qwenEngine);
      enable();
    }
    expect(await earlier).toEqual({ positions: [] });
    expect((await inspect()).status.queued).toBe(change === "replace" ? 3 : 0);
    await prep.demand(owner, demand([]));
  }
  await queue.tick();
  expect(calls).toEqual([]);
});

it("the daily allowance cannot be consumed forever by the same unfinishable edition", async () => {
  const fixture = localFixture();
  const slow = async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const r = await fixture.transport(url, init);
    if (String(url).endsWith("/chat")) now += 60100;
    return r;
  };
  const first = work(slow);
  first.enable();
  first.prep.configure(owner, { ...preparationDefaults, minutes: 1 });
  const [original] = deliver(1);
  for (let i = 0; i < 6; i++) {
    restart();
    await work(slow).queue.tick();
    expect(used(db.db, now)).toBe(i < 4 ? 60000 : 0);
    now += 86400000;
  }
  expect(fixture.calls).toHaveLength(4);
  expect((await inspect()).status.failed).toBe(1);
  const { ai } = work();
  expect(
    (await ai.request(owner, original.id, original.revision, "essence")).depth,
  ).toBe("essence");
});

it("reconciles legacy previews and external-only refusals only for explicitly selected local editions", async () => {
  const rows = deliver(4);
  const simulator = new EssenceQueue(db, new Summaries(db), () => now);
  await simulator.tick();
  const old = db.db
    .prepare("SELECT article_id FROM essence_jobs WHERE preview IS NOT NULL")
    .get()!;
  const simulated = rows.find((r) => r.id === old.article_id)!;
  const [paid, rejected, unseen] = rows.filter((r) => r !== simulated);
  const previous = db.db.prepare("SELECT * FROM ai_cache").all();
  expect(previous).toHaveLength(1);
  const stop = db.db.prepare(
    "UPDATE essence_jobs SET due=?,reason=? WHERE article_id=?",
  );
  stop.run(stopped, "local_only", paid.id);
  stop.run(stopped, "unsupported_claim", rejected.id);
  stop.run(stopped, "local_only", unseen.id);
  restart();
  const { prep, enable, queue, calls } = work();
  enable();
  await queue.tick();
  expect(calls).toEqual([]);
  prep.configure(owner, history);
  expect(await prep.demand(owner, demand([simulated, paid, rejected]))).toEqual(
    { positions: [0, 1] },
  );
  expect((await inspect()).status).toMatchObject({
    accepted: 0,
    queued: 2,
    failed: 1,
  });
  await run(queue, 4);
  expect(calls).toEqual(["essence", "review", "essence", "review"]);
  expect((await inspect()).status).toMatchObject({
    accepted: 2,
    queued: 0,
    failed: 1,
  });
  expect(db.db.prepare("SELECT * FROM ai_cache").all()).toEqual(
    expect.arrayContaining(previous),
  );
  expect(
    db.db
      .prepare("SELECT reason FROM essence_jobs WHERE article_id=?")
      .get(unseen.id)?.reason,
  ).toBe("local_only");
});

it("a suspended worker cannot bill system sleep or overwrite its replacement", async () => {
  const start = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const f = localFixture();
  const first = work(async (url, init) => {
    const res = await f.transport(url, init);
    if (f.calls.length === 1) {
      start.resolve();
      await release.promise;
    }
    return res;
  });
  first.enable();
  deliver(1);
  const tick = first.queue.tick();
  await start.promise;
  expect(used(db.db, now)).toBe(1000);
  now += 7200000;
  const other = work();
  await other.queue.tick();
  expect(other.calls).toEqual(["essence", "review"]);
  release.resolve();
  await tick;
  expect(used(db.db, now)).toBe(1000);
  expect((await inspect()).measured?.attempts).toBe(1);
  expect(f.calls).toHaveLength(1);
  expect((await inspect()).status.accepted).toBe(1);
});

it("does not estimate throughput from short provider outages, still accounts for failures", async () => {
  const w = work(async () => {
    now += 8;
    throw Error("Stopped");
  });
  w.enable();
  deliver(12);
  await run(w.queue, 5);
  const x = await inspect();
  expect(x.measured).toMatchObject({
    attempts: 5,
    reviewed: 0,
    estimateMs: null,
  });
  expect(x.status.spentMs).toBe(40);
  expect(x.status.estimatedMs).toBeUndefined();
  const f = localFixture();
  const ok = work(async (url, init) => {
    const res = await f.transport(url, init);
    if (String(url).endsWith("/chat")) now += 800;
    return res;
  });
  await run(ok.queue, 5);
  expect((await inspect()).measured).toMatchObject({
    attempts: 10,
    reviewed: 5,
    estimateMs: 1600,
  });
  expect((await inspect()).status.estimatedMs).toBe(7 * 1600);
});

it("separates a technical loss of text from publisher restrictions or missing text", async () => {
  const rows = deliver(3);
  for (const [i, { id }] of rows.entries())
    db.db
      .prepare(
        "UPDATE articles SET body='[]',metadata=json_set(metadata,'$.coverage','missing','$.outcome',?,'$.reason',?) WHERE id=?",
      )
      .run(
        i === 0 ? "technical" : null,
        i === 1 ? "The installation’s text cache is full." : "No retained text",
        id,
      );
  expect((await inspect()).status.excluded).toMatchObject({
    missing: 1,
    technical: 2,
    permission: 0,
  });
});

it("a refusal while recovering from a crash closes the edition before an expired lease can repeat it", async () => {
  const w = work();
  w.enable();
  const [a] = deliver(1);
  db.db
    .prepare("INSERT INTO preparation_worker VALUES(1,?,'stale',?)")
    .run(owner, now + leaseTime);
  db.db
    .prepare("UPDATE essence_jobs SET lease='stale',due=?")
    .run(now + leaseTime);
  restart();
  const fresh = work();
  fresh.data.review = { overall: "uncertain" };
  await expect(
    fresh.ai.request(owner, a.id, a.revision, "essence"),
  ).rejects.toBeInstanceOf(Error);
  now += leaseTime + 1;
  await fresh.queue.tick();
  expect(fresh.calls).toEqual(["essence", "review"]);
  expect((await inspect()).status.failed).toBe(1);
});
it("replaces a corrupt current key only with a newly reviewed valid result", async () => {
  const [a] = deliver(1);
  const w = work();
  w.enable();
  const valid = await w.ai.request(owner, a.id, a.revision, "essence");
  db.db
    .prepare("UPDATE ai_cache SET result=?")
    .run(JSON.stringify({ ...valid, evidence: [[999]] }));
  expect(w.queue.previews(owner, [a.id])).toEqual([]);
  w.prep.configure(owner, history);
  await w.prep.demand(owner, demand([a]));
  await w.queue.tick();
  expect(w.calls).toEqual(["essence", "review", "essence", "review"]);
  expect(w.queue.previews(owner, [a.id])).toEqual([
    { id: a.id, summary: valid },
  ]);
});
it("a later worker keeps its reading window if an expired worker receives an invalid answer", async () => {
  const make = () => {
    const entered = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const fake = localFixture();
    const w = work(async (url, init) => {
      const result = await fake.transport(url, init);
      if (fake.calls.length === 1) {
        entered.resolve();
        await release.promise;
      }
      return result;
    });
    return { w, entered, release, fake };
  };
  const old = make(),
    current = make();
  const rows = deliver(1);
  old.w.enable();
  old.w.prep.configure(owner, history);
  await old.w.prep.demand(owner, demand(rows));
  old.fake.data.point.text = "";
  const first = old.w.queue.tick();
  await old.entered.promise;
  now += leaseTime + 1;
  const second = current.w.queue.tick();
  await current.entered.promise;
  old.release.resolve();
  await first;
  current.release.resolve();
  await second;
  expect(current.fake.calls).toEqual(["essence", "review"]);
  expect((await inspect()).status.accepted).toBe(1);
});

it("a far fling replaces the abandoned window with a batch without reserving a second initial buffer", async () => {
  const articles = deliver(60);
  const { prep, enable, queue } = work();
  enable();
  prep.configure(owner, { ...history, initial: 8, batch: 4 });
  expect((await prep.demand(owner, demand(articles))).positions).toHaveLength(
    8,
  );
  expect(
    (
      await prep.demand(owner, {
        ...demand(articles.slice(45), true),
        replace: true,
      })
    ).positions,
  ).toEqual([0, 1, 2, 3]);
  await run(queue, 7);
  expect(
    queue
      .previews(
        owner,
        articles.map((a) => a.id),
      )
      .map((r) => r.id),
  ).toEqual(articles.slice(45, 49).map((a) => a.id));
});

it("returns only changed cache ids to this reader after the first pass, replaying on restart and rolling back failed mutations", async () => {
  const rows = deliver(71);
  const w = work();
  w.enable();
  const index = essenceIndex(db.db);
  const start = index(owner);
  expect(start.ids).toEqual([]);
  const [a, b] = rows;
  const result = await w.ai.request(owner, a.id, a.revision, "essence");
  const one = index(owner, "", start.cursor);
  expect(one.ids).toEqual([a.id]);
  expect(index(owner, "", one.cursor).ids).toEqual([]);
  await w.ai.request(owner, b.id, b.revision, "brief");
  expect(index(owner, "", one.cursor).ids).toEqual([]);
  // A hybrid winner can change without a source revision change.
  db.db
    .prepare("UPDATE ai_cache SET result=? WHERE article_id=?")
    .run(
      JSON.stringify({ ...result, paragraphs: ["A revised result."] }),
      a.id,
    );
  const changed = index(owner, "", one.cursor);
  expect(changed.ids).toEqual([a.id]);
  expect(index("other", "", one.cursor).ids).toEqual([]);
  expect(() =>
    db.transaction(() => {
      db.db.prepare("DELETE FROM ai_cache WHERE article_id=?").run(a.id);
      throw Error("interrupted");
    }),
  ).toThrow(/interrupted/);
  expect(index(owner, "", changed.cursor).ids).toEqual([]);
  const put = db.db.prepare("INSERT INTO ai_cache VALUES(?,?,?,?)");
  for (const row of rows.slice(1))
    put.run(
      row.id,
      row.id,
      row.revision,
      JSON.stringify({ ...result, revision: row.revision }),
    );
  const first = index(owner, "", changed.cursor);
  expect(first.ids).toHaveLength(64);
  const last = index(owner, first.after, changed.cursor);
  expect(last.ids).toHaveLength(6);
  expect(new Set([...first.ids, ...last.ids]).size).toBe(70);
  expect(index(owner, "", first.cursor).ids).toEqual([]);
  restart();
  const newer = essenceIndex(db.db);
  expect(newer(owner, "", first.cursor).ids).toHaveLength(64);
});

it("does not automatically prepare a 1,000-entry initial subscription, even after midnight or restart", async () => {
  const fake = localFixture();
  const { queue, enable } = work(async (url, init) => {
    const r = await fake.transport(url, init);
    if (String(url).endsWith("/chat")) now += 10000;
    return r;
  });
  enable();
  const seed = deliver(1000, 0, source, "", true);
  const initial = await inspect();
  await run(queue, 96);
  const sameDay = (await inspect()).status;
  restart();
  now += 86400000;
  const resumed = work();
  await resumed.queue.tick();
  const nextDay = (await inspect()).status;
  expect({
    eligible: initial.status.eligible,
    excluded: initial.arrivals.excludedInitial,
    queued: initial.status.queued,
    first: sameDay.accepted,
    pending: sameDay.queued,
    second: nextDay.accepted,
  }).toEqual({
    eligible: 1000,
    excluded: 1000,
    queued: 0,
    first: 0,
    pending: 0,
    second: 0,
  });
  expect(fake.calls).toHaveLength(0);
  expect(resumed.calls).toHaveLength(0);
  resumed.prep.configure(owner, { ...history, initial: 4, batch: 2 });
  await resumed.prep.demand(owner, demand(seed.slice(0, 80)));
  expect((await inspect()).status.queued).toBe(4);
  const [added] = deliver(1, 1000);
  now += 31000;
  const [revised] = deliver(
    1,
    900,
    [...source, "Another reading is due tomorrow."],
    "",
    true,
  );
  expect(revised.revision).not.toBe(seed[900].revision);
  await run(resumed.queue, 2);
  expect(resumed.queue.previews(owner, [added.id, revised.id])).toHaveLength(2);
  await run(resumed.queue, 8);
  expect((await inspect()).status).toMatchObject({ accepted: 6, queued: 0 });
  expect(resumed.calls).toHaveLength(12);
  await resumed.ai.request(owner, seed[12].id, seed[12].revision, "essence");
  expect((await inspect()).status.accepted).toBe(7);
}, 30000);

it("keeps OPML seeds and the first successful reactivation poll historical across failed polls and restart", async () => {
  const w = work();
  w.enable();
  const outline = {
    xmlUrl: example,
    title: "Harbour",
    folders: ["Shore", "Journals"],
  };
  const edition = (ids: number[], author = "June Bell") => ({
    url: example,
    aliases: [example],
    etag: null,
    modified: null,
    freshness: null,
    noStore: false,
    parsed: parseFeed(
      rss(
        ids
          .map(
            (i) =>
              "<item><guid>note" +
              i +
              "</guid><link>/station" +
              i +
              "</link><title>Station " +
              i +
              "</title><author>" +
              author +
              "</author><description><![CDATA[<p>" +
              source.join("</p><p>") +
              "</p>]]></description></item>",
          )
          .join(""),
      ),
      example,
    ),
  });
  const feed = db.subscribe(owner, edition([1, 2]), now, 0, outline);
  expect(db.exportOutlines(owner)).toContainEqual(outline);
  await w.queue.tick();
  expect(w.calls).toHaveLength(0);
  now += 40000;
  // A byline and new metadata change the revision but not the source text.
  deliverUpdate(db, owner, edition([1, 2], "News desk"), now);
  expect((await inspect()).status.queued).toBe(0);
  db.unsubscribe(owner, feed.id);
  db.acceptKnown(owner, feed.id, now, outline);
  now += 40000;
  const { FeedError } = await import("../service/types.ts");
  db.fail(
    db.claim(owner, feed.id, now, true)!,
    new FeedError("network", "Fictional outage"),
    now,
  );
  restart();
  const resumed = work();
  now += 90000;
  deliverUpdate(db, owner, edition([1, 2, 3, 4, 5]), now);
  expect((await inspect()).arrivals.excludedInitial).toBe(5);
  await resumed.queue.tick();
  expect(resumed.calls).toHaveLength(0);
  now += 40000;
  db.acceptKnown(owner, feed.id, now, outline);
  deliverUpdate(db, owner, edition([5, 6]), now);
  expect((await inspect()).status.queued).toBe(1);
  await resumed.queue.tick();
  expect(resumed.calls).toEqual(["essence", "review"]);
  now += 40000;
  deliverUpdate(db, owner, edition([1, 2, 3, 4, 5, 6], "Another byline"), now);
  expect((await inspect()).status.queued).toBe(0);
  expect((await inspect()).arrivals.byDay).toEqual([
    expect.objectContaining({ arrivals: 1 }),
  ]);
});
it("records actual collection boundaries even with timestamp ties, empty snapshots and legacy libraries", async () => {
  const w = work();
  w.enable();
  const [a, b] = deliver(2, 0, source, "", true);
  // Emulate a previous service without the additive provenance tables.
  db.db.exec("DROP TABLE article_origins; DROP TABLE pending_snapshots;");
  expect((await inspect()).status.queued).toBe(0);
  restart();
  const resumed = work();
  expect((await inspect()).arrivals.excludedInitial).toBe(2);
  expect((await inspect()).status.queued).toBe(0);
  const stamp = now;
  now += 3600000;
  const [fresh] = deliver(1, 2);
  db.db
    .prepare("UPDATE articles SET first_seen=? WHERE id=?")
    .run(stamp, fresh.id);
  restart();
  expect((await inspect()).arrivals.excludedInitial).toBe(2);
  expect((await inspect()).status.queued).toBe(1);
  const next = work();
  await next.queue.tick();
  expect(
    next.queue.previews(owner, [a.id, b.id, fresh.id]).map((r) => r.id),
  ).toEqual([fresh.id]);
  expect(resumed.calls).toHaveLength(0);
});

function publisherEdition(body: string, headerDirectives?: string) {
  const parsed = parseFeed(body, example, { headerDirectives });
  return {
    url: example,
    parsed,
    aliases: [example],
    freshness: null,
    etag: null,
    modified: null,
    noStore: false,
    useLimits: parsed.useLimits,
  };
}
it("does not manufacture revisions from repeated GUIDs, image metadata or weak byline changes", async () => {
  const w = work();
  w.enable();
  const entry = (link: string, author: string, extra: string) =>
    "<item>" +
    link +
    "<title>Inlet report</title><author>" +
    author +
    "</author><description><![CDATA[<p>" +
    source.join("</p><p>") +
    "</p>" +
    extra +
    "]]></description></item>";
  const repeated = (name: string, alt: string) => {
    const link = "<guid>inlet0</guid><link>/inlet0</link>";
    return publisherEdition(
      rss(
        entry(link, name, "<p>Earlier copy.</p>") +
          entry(link, name, '<img src="/coast.png" alt="' + alt + '"/>') +
          entry("", name, "<p>News from the coast.</p>"),
      ),
    );
  };
  db.subscribe(owner, repeated("June", "Gauge"), now, 0);
  expect((await inspect()).status.total).toBe(2);
  for (const edition of [
    repeated("June", "Gauge"),
    repeated("June Bell", "Coast gauge"),
  ]) {
    now += 3600000;
    deliverUpdate(db, owner, edition, now);
    await w.queue.tick();
    expect((await inspect()).status.queued).toBe(0);
  }
  expect(w.calls).toEqual([]);
  // Ambiguous anonymous rows remain distinct. We deduplicate work only.
  expect((await inspect()).status.total).toBe(3);
  expect((await inspect()).arrivals.excludedInitial).toBe(3);
});

it("keeps a pending new delivery through metadata changes without restarting completed work on license or policy edits", async () => {
  const w = work();
  w.enable();
  const poll = (body: string, policy?: string) => {
    now += 3600000;
    deliverUpdate(db, owner, publisherEdition(body, policy), now);
  };
  poll(fixtureFeed());
  const first = w.queue.tick();
  poll(fixtureFeed("Updated headline"));
  await first;
  await w.queue.tick();
  expect((await inspect()).status.accepted).toBe(1);
  poll(
    fixtureFeed(
      "Updated headline",
      source,
      "https://creativecommons.org/licenses/by-sa/4.0/",
    ),
  );
  expect((await inspect()).status.queued).toBe(0);
  poll(fixtureFeed("Updated headline"), "no external ai");
  await w.queue.tick();
  expect((await inspect()).status.queued).toBe(0);
  expect(w.calls).toEqual(["essence", "review"]);
});

it.each([true, false])(
  "only carries real arrival eligibility into first page recovery, then allows a revised page (historical %s)",
  async (historical) => {
    const w = work();
    w.enable();
    const edition = publisherEdition(fixtureFeed("Inlet report", []));
    if (historical) db.subscribe(owner, edition, now, 0);
    else deliverUpdate(db, owner, edition, now);
    await w.queue.tick();
    const { id, revision } = db.articles(owner, 1).items[0];
    const page = (last: string) => {
      now += 3600000;
      db.recordPage(
        owner,
        id,
        revision,
        {
          document: {
            nodes: [...source, last].map((t) => ({
              tag: "p" as const,
              children: [t],
            })),
            limitations: [],
          },
          coverage: "complete",
          provenance: "publisher-page",
          permissions: privateUses(true, null),
          reason: "Fictional recovery",
        },
        now,
      );
    };
    page("A follow-up survey is scheduled for May.");
    expect((await inspect()).status.queued).toBe(historical ? 0 : 1);
    await w.queue.tick();
    expect(w.calls).toHaveLength(historical ? 0 : 2);
    page("The follow-up survey was postponed until June.");
    expect((await inspect()).status.queued).toBe(1);
    await w.queue.tick();
    expect(w.calls).toHaveLength(historical ? 2 : 4);
  },
);

it("keeps all aliases of a repeated GUID, ignores linked image descriptions and only schedules a subsequent change of prose", async () => {
  const w = work();
  w.enable();
  function edition(alt: string, last: string) {
    const post = (url: string, note: string) =>
      "<item><guid>station</guid><link>/" +
      url +
      "</link><title>Gauge report</title><description><![CDATA[<p>" +
      source.join("</p><p>") +
      "</p><p>" +
      note +
      '</p><p><a href="/camera"><img alt="' +
      alt +
      '" src="/coast.png"/></a></p><ol start="' +
      (alt === "Harbour" ? 3 : 4) +
      '"><li>First note.</li></ol>]]></description></item>';
    return publisherEdition(
      rss(post("old", "Earlier report.") + post("new", last)),
    );
  }
  const first = edition("Harbour", "Later observation.");
  db.subscribe(owner, first, now, 0);
  for (const input of [first, edition("Coast", "Later observation.")]) {
    now += 3600000;
    deliverUpdate(db, owner, input, now);
    await w.queue.tick();
    expect((await inspect()).status.queued).toBe(0);
  }
  expect(w.calls).toEqual([]);
  expect(
    db.db
      .prepare(
        "SELECT DISTINCT alias FROM item_aliases WHERE alias LIKE 'url:%'",
      )
      .all(),
  ).toHaveLength(2);
  now += 3600000;
  deliverUpdate(
    db,
    owner,
    edition("Coast", "The staff checked both instruments."),
    now,
  );
  expect((await inspect()).status).toMatchObject({ total: 1, queued: 1 });
});

it("retains weak observations independently but does not classify new permalinks as new work for identical reports", async () => {
  const w = work();
  w.enable();
  const item = (path: string, extra = "") =>
    "<item><title>Station bulletin</title>" +
    (path ? "<link>/" + path + "</link>" : "") +
    "<description><![CDATA[<p>" +
    source.join("</p><p>") +
    "</p>" +
    extra +
    "]]></description></item>";
  db.subscribe(owner, publisherEdition(rss(item(""))), now, 0);
  now += 3600000;
  deliverUpdate(
    db,
    owner,
    publisherEdition(
      rss(item("").replace("Station bulletin", "A new headline")),
    ),
    now,
  );
  await w.queue.tick();
  for (const path of ["old", "new"]) {
    now += 3600000;
    deliverUpdate(db, owner, publisherEdition(rss(item(path))), now);
    await w.queue.tick();
  }
  expect(w.calls).toEqual([]);
  expect((await inspect()).status.total).toBe(4);
  now += 3600000;
  deliverUpdate(
    db,
    owner,
    publisherEdition(
      rss(
        item("shared", "<p>Tuesday survey.</p>") +
          item("shared", "<p>Wednesday survey.</p>"),
      ),
    ),
    now,
  );
  expect((await inspect()).status).toMatchObject({ total: 6, queued: 2 });
});

it("treats the preceding subscription interval as history on reactivation, even before the first successful refresh", async () => {
  const w = work();
  w.enable();
  const [a] = deliver(1);
  expect((await inspect()).status.queued).toBe(1);
  const feed = db.find(owner, example)!;
  db.unsubscribe(owner, feed.id);
  db.acceptKnown(owner, feed.id, now);
  await w.queue.tick();
  now += 3600000;
  expect(deliver(1)).toEqual([a]);
  await w.queue.tick();
  expect(w.calls).toEqual([]);
  expect((await inspect()).status.queued).toBe(0);
  now += 3600000;
  deliver(1, 1);
  expect((await inspect()).status.queued).toBe(1);
});

it.each([true, false])(
  "the first RSS body retains the new article cutoff, even if the worker saw an empty headline (initial %s)",
  async (initial) => {
    const w = work();
    w.enable();
    deliver(1, 0, [], "", initial);
    await w.queue.tick();
    expect(w.calls).toEqual([]);
    now += 3600000;
    const headline = publisherEdition(
      fixtureFeed("Inlet report 0", [])
        .replaceAll("inlet", "inlet0")
        .replace("June Bell", "Editorial team"),
    );
    deliverUpdate(db, owner, headline, now);
    await w.queue.tick();
    expect(w.calls).toEqual([]);
    now += 3600000;
    deliver(1, 0, source, "", initial);
    expect((await inspect()).status.queued).toBe(initial ? 0 : 1);
    await w.queue.tick();
    expect(w.calls).toEqual(initial ? [] : ["essence", "review"]);
  },
);

it("keeps all legacy reactivation batches out when an old gap survives multiple subscriptions", async () => {
  const w = work();
  deliver(1, 0, source, "", true);
  w.enable();
  const id = db.find(owner, example)!.id;
  for (let i = 1; i <= 2; i++) {
    db.unsubscribe(owner, id);
    now += 3600000;
    db.acceptKnown(owner, id, now);
    deliver(1, i);
  }
  // PR18 coalesced gaps, so only the first return had a visible boundary.
  db.db.exec("DROP TABLE article_origins; DROP TABLE pending_snapshots;");
  const report = await inspect();
  expect(report.arrivals.excludedInitial).toBe(3);
  expect(report.status.queued).toBe(0);
  restart();
  expect((await inspect()).status.queued).toBe(0);
  now += 40000;
  const [revision] = deliver(1, 2, [
    ...source,
    "The office will repeat the checks.",
  ]);
  restart();
  const resumed = work();
  expect((await inspect()).status.queued).toBe(1);
  await run(resumed.queue, 2);
  expect(resumed.calls).toEqual(["essence", "review"]);
  expect(resumed.queue.previews(owner, [revision.id])).toHaveLength(1);
});

it("keeps a proven pending delivery on a continuous legacy feed", async () => {
  const w = work();
  deliver(1, 0, source, "", true);
  w.enable();
  now += 40000;
  const [fresh] = deliver(1, 1);
  db.db.exec("DROP TABLE article_origins; DROP TABLE pending_snapshots;");
  expect((await inspect()).status.queued).toBe(1);
  restart();
  const resumed = work();
  await resumed.queue.tick();
  expect(resumed.queue.previews(owner, [fresh.id])).toHaveLength(1);
});

it("repairs an early M10 gap inference once without losing cached results, revisions or later arrivals", async () => {
  const w = work();
  deliver(1, 0, source, "", true);
  w.enable();
  now += 2 * 3600000;
  const [cached, ambiguous] = deliver(3, 1);
  await w.ai.request(owner, cached.id, cached.revision, "essence");
  now += 40000;
  const [revision] = deliver(1, 3, [
    ...source,
    "The office will repeat the checks.",
  ]);
  const preferences = () =>
    db.db.prepare("SELECT value FROM settings WHERE name='qwen/local'").get();
  const prior = preferences();
  expect((await inspect()).status.queued).toBe(2);
  // This is the shape left by #19 with a first-change eligibility marker
  // and no way to distinguish inferred from observed first deliveries.
  db.db.exec("DROP TABLE legacy_snapshots");
  const before = await inspect();
  expect(before.status).toMatchObject({ queued: 1, accepted: 1 });
  restart();
  expect((await inspect()).status).toEqual(before.status);
  expect(preferences()).toEqual(prior);
  expect(db.arrivals.origin(ambiguous.id)).toEqual({
    initial: true,
    fresh: false,
  });
  expect(db.arrivals.origin(revision.id).fresh).toBe(true);
  now += 40000;
  const [fresh] = deliver(1, 4);
  restart();
  const resumed = work();
  expect((await inspect()).status.queued).toBe(2);
  await run(resumed.queue, 3);
  expect(resumed.calls).toEqual(["essence", "review", "essence", "review"]);
  const ids = [cached.id, revision.id, fresh.id];
  expect(
    resumed.queue.previews(owner, [...ids, ambiguous.id]).map((p) => p.id),
  ).toEqual(ids);
  await resumed.ai.request(owner, ambiguous.id, ambiguous.revision, "essence");
  expect(resumed.queue.previews(owner, [ambiguous.id])).toHaveLength(1);
});

const manualRequest = (
  editions: Demand["editions"],
  previous: string | null = null,
) => ({
  action: "start" as const,
  size: 5 as const,
  id: randomUUID(),
  previous,
  editions,
});
it("runs only an explicit batch while automatic work stays paused, discovers eligible opened articles and never replays a stale tap", async () => {
  const entries = deliver(12);
  new ReadingSync(db).exchange(owner, {
    cursor: 0,
    updates: [
      {
        articleId: entries[1].id,
        edit: {
          field: "progress",
          opened: true,
          publisherOpened: false,
          clock: 1,
          at: now,
          op: randomUUID(),
        },
      },
    ],
  });
  const w = work();
  w.enable();
  const options = { ...preparationDefaults, paused: true };
  w.prep.configure(owner, options);
  const manual = w.prep.manual;
  await w.ai.request(owner, entries[0].id, entries[0].revision, "essence");
  const { positions } = await manual.command(owner, {
    action: "scan",
    editions: entries,
  });
  expect(positions).toEqual(entries.slice(1).map((_, i) => i + 1));
  expect(manual.status(owner).batch).toBeUndefined();
  const input = manualRequest(entries.slice(1, 6));
  const second = manualRequest(entries.slice(6, 11));
  const starts = await Promise.all(
    [input, input, second].map((c) => manual.command(owner, c)),
  );
  for (const s of starts)
    expect(s.batch).toMatchObject({
      id: input.id,
      requested: 5,
      selected: 5,
      processed: 0,
      ready: 0,
      phase: "queued",
    });
  await w.prep.demand(owner, demand([]));
  await w.queue.tick();
  expect(manual.status(owner).batch).toMatchObject({
    ready: 1,
    processed: 1,
    phase: "queued",
  });
  expect(w.queue.previews(owner, [entries[1].id])).toHaveLength(1);
  w.data.review = { overall: "uncertain" };
  await w.queue.tick();
  restart();
  const next = work();
  const resumed = next.prep.manual;
  expect(resumed.status(owner).batch).toMatchObject({
    id: input.id,
    processed: 2,
    ready: 1,
    skipped: 1,
  });
  await run(next.queue, 10);
  const done = {
    id: input.id,
    requested: 5,
    processed: 5,
    ready: 4,
    skipped: 1,
    cancelled: 0,
    phase: "completed",
  };
  expect((await resumed.command(owner, second)).batch).toMatchObject(done);
  expect((await resumed.command(owner, input)).batch).toMatchObject(done);
  expect(
    (await resumed.command(owner, { action: "scan", editions: entries }))
      .positions,
  ).toEqual([6, 7, 8, 9, 10, 11]);
  expect((await inspect()).status.options).toEqual(options);
  expect(next.calls).toEqual(
    Array.from({ length: 3 }, () => ["essence", "review"]).flat(),
  );
  expect(db.db.prepare("SELECT count(*) n FROM ai_usage").get()!.n).toBe(0);
});
it("reports real generation and checking, never an early success, and cancels only the remaining work", async () => {
  const entries = deliver(4);
  const fake = localFixture();
  const generate = Promise.withResolvers<void>(),
    review = Promise.withResolvers<void>(),
    resume = Promise.withResolvers<void>(),
    finish = Promise.withResolvers<void>();
  const w = work(async (url, init) => {
    const result = await fake.transport(url, init);
    if (String(url).endsWith("/chat")) {
      now += 500;
      if (fake.calls.length === 3) {
        generate.resolve();
        await resume.promise;
      }
      if (fake.calls.length === 4) {
        review.resolve();
        await finish.promise;
      }
    }
    return result;
  });
  w.enable();
  const batch = w.prep.manual,
    input = manualRequest(entries);
  await batch.command(owner, input);
  await w.queue.tick();
  const running = w.queue.tick();
  await generate.promise;
  expect(batch.status(owner).batch).toMatchObject({
    phase: "generating",
    ready: 1,
    processed: 1,
  });
  resume.resolve();
  await review.promise;
  expect(batch.status(owner).batch).toMatchObject({
    phase: "checking",
    ready: 1,
    processed: 1,
  });
  expect(
    (await batch.command(owner, { action: "cancel", id: randomUUID() })).batch
      ?.phase,
  ).toBe("checking");
  await batch.command(owner, { action: "cancel", id: input.id });
  await running;
  finish.resolve();
  await run(w.queue, 5);
  expect(used(db.db, now)).toBe(2000);
  expect(batch.status(owner).batch).toMatchObject({
    phase: "cancelled",
    selected: 4,
    ready: 1,
    processed: 1,
    cancelled: 3,
  });
  expect(
    w.queue.previews(
      owner,
      entries.map((e) => e.id),
    ),
  ).toHaveLength(1);
  expect(fake.calls).toHaveLength(4);
});
it("respects local opt-in, the daily meter and publication rights while manual work is pending", async () => {
  const entries = deliver(4);
  const fake = localFixture();
  const w = work(async (url, init) => {
    const result = await fake.transport(url, init);
    if (String(url).endsWith("/chat")) now += 2000;
    return result;
  });
  const b = w.prep.manual,
    c = manualRequest(entries);
  expect((await b.command(owner, c)).batch).toBeUndefined();
  w.enable();
  w.prep.configure(owner, { ...preparationDefaults, fresh: false });
  db.db
    .prepare("INSERT INTO preparation_days VALUES(?,?)")
    .run(Math.floor(now / 86400000), 1799000);
  await b.command(owner, c);
  await run(w.queue, 6);
  expect(fake.calls).toEqual(["essence"]);
  expect(b.status(owner)).toMatchObject({
    remainingMs: 0,
    batch: { ready: 0, processed: 0 },
  });
  expect(used(db.db, now)).toBe(1800000);
  now += 86400000;
  w.ai.configure(owner, false, 0, qwenEngine);
  await w.queue.tick();
  expect(b.status(owner).enabled).toBe(false);
  expect(fake.calls).toHaveLength(1);
  w.enable();
  deliver(4, 0, source, "No AI inference");
  await run(w.queue, 4);
  expect(b.status(owner).batch).toMatchObject({
    phase: "completed",
    processed: 4,
    skipped: 4,
    ready: 0,
  });
  expect(fake.calls).toHaveLength(1);
});
it("recovers an expired manual lease and lets a foreground reading interrupt and resume a different job", async () => {
  const rows = deliver(3);
  const w = work();
  w.enable();
  await w.prep.manual.command(owner, manualRequest(rows.slice(0, 1)));
  db.db
    .prepare("INSERT INTO preparation_worker VALUES(1,?,'dead',?)")
    .run(owner, now + leaseTime);
  db.db
    .prepare(
      "UPDATE essence_jobs SET due=?,lease='dead',attempts=1 WHERE article_id=?",
    )
    .run(now + leaseTime, rows[0].id);
  restart();
  const fake = localFixture(),
    hold = Promise.withResolvers<void>(),
    entered = Promise.withResolvers<void>();
  const again = work(async (url, init) => {
    const result = await fake.transport(url, init);
    if (String(url).endsWith("/chat") && fake.calls.length === 1) {
      entered.resolve();
      await hold.promise;
    }
    return result;
  });
  await again.queue.tick();
  expect(fake.calls).toEqual([]);
  now += leaseTime;
  const pending = again.queue.tick();
  await entered.promise;
  await again.ai.request(owner, rows[1].id, rows[1].revision, "brief");
  await pending;
  hold.resolve();
  expect(fake.calls).toEqual(["essence", "brief", "review"]);
  expect(again.prep.manual.status(owner).batch?.phase).toBe("queued");
  now += 65000;
  await run(again.queue, 4);
  expect(again.prep.manual.status(owner).batch).toMatchObject({
    phase: "completed",
    ready: 1,
  });
  expect(fake.calls).toEqual([
    "essence",
    "brief",
    "review",
    "essence",
    "review",
  ]);
});
it.each([5, 10, 20] as const)(
  "bounds a %i-article request, independently of the history window",
  async (size) => {
    const entries = deliver(22);
    const { prep, enable } = work();
    enable();
    const command = { ...manualRequest(entries), size };
    await expect(prep.manual.command(owner, command)).rejects.toMatchObject({
      code: "invalid_batch",
    });
    expect(
      (
        await prep.manual.command(owner, {
          ...command,
          editions: entries.slice(0, size),
        })
      ).batch,
    ).toMatchObject({ requested: size, selected: size });
    expect(
      db.db.prepare("SELECT count(*) n FROM preparation_window").get()!.n,
    ).toBe(0);
  },
);

it("maintains the latest 100 across restarts without a browser, beyond the daily cap, including opened but excluding archived articles", async () => {
  const entries = deliver(102, 0, source, "", true).sort((a, b) =>
    a.id.localeCompare(b.id),
  );
  const sync = new ReadingSync(db);
  sync.exchange(owner, {
    cursor: 0,
    updates: [
      {
        articleId: entries[0].id,
        edit: {
          field: "archived",
          value: true,
          clock: 1,
          at: now,
          op: randomUUID(),
        },
      },
      {
        articleId: entries[1].id,
        edit: {
          field: "progress",
          opened: true,
          publisherOpened: false,
          clock: 2,
          at: now,
          op: randomUUID(),
        },
      },
    ],
  });
  const w = work();
  w.enable();
  db.db
    .prepare("INSERT INTO preparation_days VALUES(?,?)")
    .run(Math.floor(now / 86400000), 1800000);
  w.prep.configure(owner, { ...history, continuous: true });
  await w.queue.tick();
  expect(
    w.ai.hasSaved(owner, entries[1].id, entries[1].revision, "essence"),
  ).toBe(true);
  restart();
  now += 3600000;
  const second = work();
  await run(second.queue, 102);
  expect((await inspect()).status.latest).toEqual({
    total: 100,
    ready: 100,
    unverified: 0,
  });
  expect(second.calls).toHaveLength(297);
  for (const index of [0, 101])
    expect(
      second.ai.hasSaved(
        owner,
        entries[index].id,
        entries[index].revision,
        "essence",
      ),
    ).toBe(false);
  now += 5000;
  const [fresh] = deliver(1, 102);
  second.prep.configure(owner, { ...history, continuous: true, paused: true });
  await second.queue.tick();
  expect((await inspect()).status.latest?.ready).toBe(99);
  second.prep.configure(owner, { ...history, continuous: true });
  await second.queue.tick();
  expect(second.ai.hasSaved(owner, fresh.id, fresh.revision, "essence")).toBe(
    true,
  );
  expect((await inspect()).status.latest?.ready).toBe(100);
  second.prep.configure(owner, history);
  expect(second.prep.hint(owner).active).toBe(false);
});
it("keeps the generated Essence with an advisory when the reviewer rejects the claim", async () => {
  const [e] = deliver(1);
  const w = work();
  w.enable();
  db.db
    .prepare(
      "UPDATE essence_jobs SET due=?,attempts=4,reason='unsupported_claim' WHERE article_id=?",
    )
    .run(stopped, e.id);
  w.data.review = {
    s1: "unsupported",
    s1_p1: "supported",
    s1_p2: "supported",
    overall: "unsupported",
  };
  w.prep.configure(owner, { ...history, continuous: true });
  await run(w.queue, 4);
  // One bounded correction. The fixture repeats the rejected claim,
  // so the worker must not review it again or overwrite the first draft.
  expect(w.calls).toEqual(["essence", "review", "essence"]);
  const saved = await w.ai.request(
    owner,
    e.id,
    e.revision,
    "essence",
    false,
    "cached",
  );
  expect(saved.paragraphs).toEqual([w.data.point.text]);
  expect(saved.advisory).toBe(true);
  expect(saved.reviewIssues).toEqual([
    "claim-unsupported",
    "context-unsupported",
  ]);
  expect((await inspect()).status.latest?.unverified).toBe(1);
  expect(w.queue.previews(owner, [e.id])[0].summary).toEqual(saved);
});
it("keeps the generated draft on malformed review and still enforces local permissions", async () => {
  const [e] = deliver(1);
  const fx = localFixture();
  let answers = 0;
  const w = work(async (url, init) => {
    if (String(url).endsWith("/api/chat") && ++answers === 2)
      fx.data.review = {};
    else fx.data.review = undefined;
    return fx.transport(url, init);
  });
  w.enable();
  w.prep.configure(owner, { ...history, continuous: true });
  await w.queue.tick();
  expect(fx.calls).toEqual(["essence", "review"]);
  expect(w.queue.previews(owner, [e.id])[0].summary.advisory).toBe(true);
  expect(w.queue.previews(owner, [e.id])[0].summary.paragraphs[0]).toBe(
    fx.data.point.text,
  );
  now += 3600000;
  const [blocked] = deliver(1, 22, source, "No AI inference");
  await run(w.queue, 4);
  expect(w.queue.previews(owner, [blocked.id])).toEqual([]);
  expect(fx.calls).toHaveLength(2);
});
it("keeps retrying recoverable local outages with backoff and preserves the cap when switched off", async () => {
  const [e] = deliver(1);
  const fx = localFixture();
  let probes = 0;
  const w = work(async (url, init) => {
    if (String(url).endsWith("/tags") && probes++ < 5)
      return new Response("", { status: 503 });
    return fx.transport(url, init);
  });
  w.enable();
  w.prep.configure(owner, { ...history, continuous: true });
  for (let i = 1; i <= 5; i++) {
    await run(w.queue, 3);
    expect(probes).toBe(i);
    now += 3600000;
  }
  await run(w.queue, 2);
  expect(w.ai.hasSaved(owner, e.id, e.revision, "essence")).toBe(true);
  expect(fx.calls).toEqual(["essence", "review", "review"]);
  w.prep.configure(owner, history);
  expect((await inspect()).status.remainingMs).toBe(1800000);
});
it("generates a paraphrase from selected passages of oversized editions with original references", async () => {
  const [e] = deliver(
    1,
    0,
    Array.from(
      { length: 600 },
      (_, i) =>
        "The inlet survey recorded water levels near the western station during the storm on day " +
        i +
        ".",
    ),
  );
  const w = work();
  w.enable();
  w.prep.configure(owner, { ...history, continuous: true });
  await run(w.queue, 3);
  const line = w.queue.previews(owner, [e.id])[0]?.summary;
  expect(line?.paragraphs).toEqual([w.data.point.text]);
  expect(line).toMatchObject({
    advisory: true,
    sampled: true,
    evidence: [[1, 14]],
  });
  // Three context windows cover the full edition, including its end.
  expect(w.calls).toEqual(["essence", "review", "review", "review"]);
});

it("replaces PR 32 extracts, reopens old failures once and preserves generated results after restart", async () => {
  const [old, blocked, kept] = deliver(3);
  const w = work();
  w.enable();
  w.prep.configure(owner, { ...history, continuous: true });
  const valid = await w.ai.request(owner, kept.id, kept.revision, "essence");
  const stale = await w.ai.request(owner, old.id, old.revision, "essence");
  const quote = JSON.stringify({
    ...stale,
    paragraphs: ["Source extract · “" + source[0] + "”"],
  });
  db.db
    .prepare("UPDATE ai_cache SET result=? WHERE article_id=?")
    .run(quote, old.id);
  db.db
    .prepare("UPDATE essence_jobs SET preview=? WHERE article_id=?")
    .run(quote, old.id);
  db.db
    .prepare(
      "UPDATE essence_jobs SET due=?,reason='unsupported_claim' WHERE article_id=?",
    )
    .run(stopped, blocked.id);
  db.db
    .prepare(
      "INSERT INTO continuous_failures SELECT article_id,change_seq FROM essence_jobs WHERE article_id=?",
    )
    .run(blocked.id);
  db.db.exec("DROP TABLE preparation_migrations");
  const settings = db.db.prepare("SELECT * FROM settings ORDER BY rowid").all();
  restart();
  const next = work();
  expect(db.db.prepare("SELECT * FROM settings ORDER BY rowid").all()).toEqual(
    settings,
  );
  next.data.review = { overall: "uncertain" };
  expect(next.queue.previews(owner, [old.id])).toEqual([]);
  await run(next.queue, 6);
  expect(next.calls).toEqual(["essence", "review", "essence", "review"]);
  expect((await inspect()).status.latest).toEqual({
    total: 3,
    ready: 3,
    unverified: 2,
  });
  expect(next.queue.previews(owner, [kept.id])[0].summary).toEqual(valid);
  restart();
  const last = work();
  await run(last.queue, 4);
  expect(last.calls).toEqual([]);
  expect(last.queue.previews(owner, [old.id])[0].summary.paragraphs).toEqual([
    next.data.point.text,
  ]);
});
it("retries a copied sentence with a simpler prompt and never publishes a verbatim fallback", async () => {
  const [e] = deliver(1);
  const fx = localFixture();
  const original = fx.data.point.text;
  fx.data.point.text = source[0];
  const w = work(async (...args) => {
    const res = await fx.transport(...args);
    if (fx.calls.length) fx.data.point.text = original;
    return res;
  });
  w.enable();
  w.prep.configure(owner, { ...history, continuous: true });
  await w.queue.tick();
  expect(fx.calls).toEqual(["essence", "essence", "review", "review"]);
  expect(w.queue.previews(owner, [e.id])[0].summary).toMatchObject({
    reviewIssues: ["simpler-draft"],
    paragraphs: [original],
    advisory: true,
  });
});
it("does not turn bad passage IDs into genuine citations or retry forever", async () => {
  const [e] = deliver(1);
  const w = work();
  w.data.point.via = [999];
  w.enable();
  w.prep.configure(owner, { ...history, continuous: true });
  await run(w.queue, 4);
  expect(w.calls).toEqual(["essence", "essence"]);
  expect(w.queue.previews(owner, [e.id])).toEqual([]);
  const report = await inspect();
  expect(report.status.latest).toEqual({ total: 1, ready: 0, unverified: 0 });
  expect(report.status.failed).toBe(1);
  expect(report.status.queued).toBe(0);
  restart();
  const next = work();
  await run(next.queue, 3);
  expect(next.calls).toEqual([]);
});
it("keeps a draft when the review transport fails", async () => {
  const [e] = deliver(1);
  const fx = localFixture();
  const w = work(async (...args) =>
    fx.calls.length ? new Response("", { status: 503 }) : fx.transport(...args),
  );
  w.enable();
  w.prep.configure(owner, { ...history, continuous: true });
  await w.queue.tick();
  expect(w.queue.previews(owner, [e.id])[0].summary).toMatchObject({
    paragraphs: [fx.data.point.text],
    advisory: true,
  });
});
