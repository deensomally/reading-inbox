import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Catalog } from "../service/catalog.ts";
import { parseFeed } from "../service/parser.ts";
import { feedApp } from "../service/app.ts";
import { LocalQwen } from "../service/local-qwen.ts";
import { PrivateBeta } from "../service/private-beta.ts";
import { Summaries } from "../service/summaries.ts";
import { simulatedProvider } from "../service/summary-provider.ts";
import {
  betaEngine,
  betaPolicy,
  qwenEngine,
  type Depth,
} from "../shared/summary.ts";
import {
  defaultDepths,
  fullDepths,
  mergeDepths,
  optionalDepths,
  setDepth,
  type ReadingPreferences,
} from "../shared/reading-preferences.ts";
import { BrowserSession, ServiceError } from "../src/data/connection";
import { acceptSnapshots, type Snapshot } from "../src/data/summary-order";
import {
  LiveLibrary,
  adaptDelivery,
  type Delivery,
} from "../src/data/live-library";
import {
  changeDepth,
  readDepths,
  syncDepths,
} from "../src/data/reading-preferences";
import { liveStageSummary } from "../src/data/live-summaries";
import {
  fixtureFeed,
  fixtureTransport,
  groundedAnswer,
  soundReview,
} from "./ai/terra-fixture.ts";
import { localFixture } from "./ai/qwen-fixture.ts";
import { example } from "./feeds/publisher.ts";

const owner = "local";
let db: Catalog, dir: string;
const open = () => new Catalog(join(dir, "feeds.sqlite"));
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rb-depth-"));
  db = open();
  db.subscribe(
    owner,
    {
      url: example,
      aliases: [example],
      modified: null,
      etag: null,
      freshness: null,
      noStore: false,
      parsed: parseFeed(fixtureFeed(), example),
    },
    Date.now(),
    0,
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  if (db.db.isOpen) db.close();
  rmSync(dir, { recursive: true, force: true });
});
const choose = (
  prefs: ReadingPreferences,
  brief: boolean,
  understanding: boolean,
) => setDepth(setDepth(prefs, "brief", brief), "understanding", understanding);
const edition = () => db.article(owner, db.articles(owner, 1).items[0].id);
const cache = () => db.db.prepare("SELECT * FROM ai_cache ORDER BY key").all();
const ledger = () => db.db.prepare("SELECT * FROM ai_usage ORDER BY id").all();

for (const [brief, understanding] of [
  [true, false],
  [false, false],
  [false, true],
  [true, true],
]) {
  it.each(["qwen", "beta", "simulated"])(
    "gates %s requests independently and keeps cache and receipts across restart with Brief " +
      brief +
      ", Understanding " +
      understanding,
    async (mode) => {
      const a = edition(),
        local = localFixture(),
        beta = fixtureTransport(),
        provider = simulatedProvider();
      const calls: string[] = [];
      const service = () =>
        mode === "qwen"
          ? new LocalQwen(db, local.transport)
          : mode === "beta"
            ? new PrivateBeta(db, beta)
            : new Summaries(db, {
                provider: {
                  ...provider,
                  generate(input, signal) {
                    calls.push(input.depth);
                    return provider.generate(input, signal);
                  },
                },
              });
      const count = () => local.calls.length + beta.wires.length + calls.length;
      let ai = service();
      expect(db.depths.read(owner)).toEqual(defaultDepths);
      const prefs = db.depths.exchange(
        owner,
        choose(defaultDepths, brief, understanding),
      );
      if (ai instanceof LocalQwen || ai instanceof PrivateBeta)
        expect(ai.settings(owner).enabled).toBe(false);
      if (ai instanceof LocalQwen) ai.configure(owner, true, 0, qwenEngine);
      if (ai instanceof PrivateBeta) ai.configure(owner, true, 25, betaPolicy);
      const ask = async (depth: Depth) =>
        ai.request(owner, a.id, a.revision, depth, false, "detail");
      const verify = async () => {
        for (const d of optionalDepths) {
          if (prefs[d].enabled)
            await expect(ask(d)).resolves.toMatchObject({
              depth: d,
              coverage: a.coverage,
              revision: a.revision,
            });
          else
            await expect(ask(d)).rejects.toMatchObject({
              code: "depth_disabled",
            });
        }
      };
      await verify();
      const previous = count();
      expect(previous).toBe(
        (Number(brief) + Number(understanding)) *
          (mode === "simulated" ? 1 : 2),
      );
      if (!brief && understanding && mode === "qwen")
        expect(local.calls).toEqual(["understanding", "review"]);
      const saved = cache(),
        accounting = ledger();
      db.depths.exchange(owner, choose(prefs, false, false));
      db.close();
      db = open();
      ai = service();
      for (const d of optionalDepths)
        await expect(ask(d)).rejects.toMatchObject({ code: "depth_disabled" });
      db.depths.exchange(
        owner,
        choose(db.depths.read(owner), brief, understanding),
      );
      await verify();
      expect(count()).toBe(previous);
      expect(cache()).toEqual(saved);
      expect(ledger()).toEqual(accounting);
      expect(db.depths.read("other")).toEqual(defaultDepths);
      if (mode === "beta") {
        const paused = new LocalQwen(db, local.transport);
        for (const d of optionalDepths)
          if (prefs[d].enabled)
            expect(
              (await paused.request(owner, a.id, a.revision, d)).engine,
            ).toBe(betaEngine);
        expect(local.calls).toEqual([]);
        expect(ledger()).toEqual(accounting);
      }
    },
  );
}

it("rejects unpaired and malformed exchanges, ignores stale clocks and enforces service checks before a cache lookup", async () => {
  const mock = localFixture(),
    { app } = feedApp(db, { localQwen: mock });
  try {
    const headers = { authorization: "Bearer " + db.credential(owner) };
    const post = (payload: object, paired = true) =>
      app.inject({
        url: "/api/reading-depths",
        method: "POST",
        headers: paired ? headers : {},
        payload,
      });
    const a = edition();
    const read = (depth: Depth, details: object = {}) =>
      app.inject({
        url: "/api/articles/" + a.id + "/summary",
        method: "POST",
        headers,
        payload: { depth, revision: a.revision, ...details },
      });
    expect((await post(fullDepths, false)).statusCode).toBe(401);
    for (const invalid of [
      {},
      { ...defaultDepths, key: "forbidden" },
      { ...defaultDepths, understanding: { enabled: true, clock: 0 } },
      { ...defaultDepths, brief: { enabled: 0, clock: 1 } },
      { ...defaultDepths, brief: { enabled: false, clock: 1.5 } },
    ])
      expect((await post(invalid)).statusCode).toBe(400);
    const ai = new LocalQwen(db, mock.transport);
    expect(ai.settings(owner).enabled).toBe(false);
    expect((await post(defaultDepths)).json()).toEqual(defaultDepths);
    ai.configure(owner, true, 0, qwenEngine);
    expect((await read("brief")).statusCode).toBe(200);
    const saved = cache();
    const disabled = choose(defaultDepths, false, false);
    expect((await post(disabled)).json()).toEqual(disabled);
    expect((await post(defaultDepths)).json()).toEqual(disabled);
    for (const depth of optionalDepths)
      for (const details of [{}, { cachedOnly: true }, { moreDetail: true }]) {
        expect((await read(depth, details)).json().error).toBe(
          "depth_disabled",
        );
      }
    expect((await post(setDepth(disabled, "brief", true))).statusCode).toBe(
      200,
    );
    expect((await read("brief", { depthClock: 0 })).json().error).toBe(
      "depth_disabled",
    );
    expect((await read("brief", { depthClock: 2 })).statusCode).toBe(200);
    expect(cache()).toEqual(saved);
    expect(mock.calls).toEqual(["brief", "review"]);
  } finally {
    await app.close();
  }
});

it.each([1, 2])(
  "closes an in-flight beta depth after receipt %i without losing usage or committing the answer",
  async (phase) => {
    const a = edition();
    const stub = fixtureTransport((request, n) => {
      if (n === phase)
        db.depths.exchange(owner, setDepth(defaultDepths, "brief", false));
      return n === 1 ? groundedAnswer(request) : soundReview(request);
    });
    const ai = new PrivateBeta(db, stub);
    ai.configure(owner, true, 25, betaPolicy);
    await expect(
      ai.request(owner, a.id, a.revision, "brief"),
    ).rejects.toMatchObject({ code: "depth_disabled" });
    expect(stub.wires).toHaveLength(phase);
    expect(ledger().map((row) => row.state)).toEqual(
      Array(phase).fill("settled"),
    );
    expect(cache()).toEqual([]);
  },
);

it("aborts a stalled local transport, ignores a late answer and does not cancel a different depth", async () => {
  const mock = localFixture(),
    a = edition(),
    release = Promise.withResolvers<void>(),
    started = Promise.withResolvers<AbortSignal>();
  const ai = new LocalQwen(db, async (url, init) => {
    const result = await mock.transport(url, init);
    if (mock.calls.length === 1 && !startedOnce) {
      startedOnce = true;
      started.resolve(init!.signal!);
      await release.promise;
    }
    return result;
  });
  let startedOnce = false;
  ai.configure(owner, true, 0, qwenEngine);
  const response = ai.request(owner, a.id, a.revision, "brief");
  const signal = await started.promise;
  db.depths.exchange(owner, fullDepths);
  expect(signal.aborted).toBe(false);
  db.depths.exchange(owner, setDepth(fullDepths, "brief", false));
  expect(signal.aborted).toBe(true);
  await expect(response).rejects.toMatchObject({ code: "depth_disabled" });
  release.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  expect(cache()).toEqual([]);
  expect(mock.calls).toEqual(["brief"]);
});

it("merges independent browser edits across a lost reply, restart and stale acknowledgement", async () => {
  const name = crypto.randomUUID();
  let browser = new LiveLibrary(name);
  const arrived = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  let lose = true;
  const session = {
    async request<T>(path: string, _method?: string, body?: unknown) {
      expect(path).toBe("reading-depths");
      const result = db.depths.exchange(owner, body);
      arrived.resolve();
      await release.promise;
      if (lose) throw Error("Lost reply");
      return result as T;
    },
  };
  try {
    await changeDepth(browser, "brief", false);
    const first = syncDepths(browser, session);
    await arrived.promise;
    await changeDepth(browser, "understanding", true);
    release.resolve();
    await expect(first).rejects.toThrow("Lost reply");
    browser.close();
    browser = new LiveLibrary(name);
    const expected = choose(defaultDepths, false, true);
    expect(await readDepths(browser)).toEqual({
      choices: expected,
      pending: true,
    });
    lose = false;
    expect(await syncDepths(browser, session)).toEqual({
      choices: expected,
      pending: false,
    });
    expect(db.depths.read(owner)).toEqual(expected);
    expect(
      await syncDepths(browser, {
        async request<T>() {
          return defaultDepths as T;
        },
      }),
    ).toEqual({ choices: expected, pending: false });
    expect((await syncDepths(browser, session)).pending).toBe(false);
    const conflict = { ...expected, brief: { enabled: true, clock: 1 } };
    expect(mergeDepths(expected, conflict)).toEqual(expected);
    expect(mergeDepths(conflict, expected)).toEqual(expected);
  } finally {
    await browser.delete();
  }
});

it.each([false, true])(
  "rechecks the browser depth before dispatch after delayed authentication (renewal %s)",
  async (renew) => {
    const browser = new LiveLibrary(crypto.randomUUID());
    const a = adaptDelivery(edition() as Delivery);
    await browser.articles.put(a);
    const { privateKey } = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign", "verify"],
    );
    const session = new BrowserSession({
      id: "browser",
      key: privateKey,
      deviceId: "fiction",
      libraryId: "reader",
    });
    const login = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    let signed = 0,
      dispatched = 0;
    vi.stubGlobal("location", { origin: "http://localhost:5173" });
    vi.stubGlobal("fetch", async (url: string) => {
      if (url === "/api/browser/challenge")
        return Response.json({ nonce: "fixture" });
      if (url === "/api/browser/login") {
        if (++signed === (renew ? 2 : 1)) {
          login.resolve();
          await release.promise;
        }
        return Response.json({
          libraryId: "reader",
          accessToken: "fiction",
          expiresAt: Date.now() + 60000,
        });
      }
      if (url.endsWith("/summary")) dispatched++;
      return Response.json({ error: "session_expired" }, { status: 401 });
    });
    try {
      const request = liveStageSummary(browser, session, a, "brief", false);
      await login.promise;
      await changeDepth(browser, "brief", false);
      release.resolve();
      await expect(request).rejects.toMatchObject({ code: "depth_disabled" });
      expect(dispatched).toBe(renew ? 1 : 0);
    } finally {
      release.resolve();
      await browser.delete();
    }
  },
);

it("does not dispatch when a different tab disables Brief during the last edition lookup", async () => {
  const name = crypto.randomUUID();
  const browser = new LiveLibrary(name);
  const other = new LiveLibrary(name);
  const a = adaptDelivery(edition() as Delivery);
  let dispatched = 0;
  const original = browser.articles.get.bind(browser.articles);
  const lookup = vi.spyOn(browser.articles, "get");
  const session = {
    async request(
      ...args: Parameters<BrowserSession["request"]>
    ): Promise<never> {
      // Hold the last article lookup across a committed local edit, while
      // the other tab has not yet sent the new choice to the service.
      lookup.mockImplementationOnce(() =>
        original(a.id).then(async (row) => {
          await changeDepth(other, "brief", false);
          return row;
        }),
      );
      await args[4]!();
      dispatched++;
      throw Error("Unexpected dispatch");
    },
  };
  try {
    await browser.articles.put(a);
    await expect(
      liveStageSummary(browser, session, a, "brief", false),
    ).rejects.toMatchObject({ code: "depth_disabled" });
    expect((await readDepths(other)).pending).toBe(true);
    expect(dispatched).toBe(0);
  } finally {
    lookup.mockRestore();
    other.close();
    await browser.delete();
  }
});

it("shares session renewal if another request invalidates a token while the last permission check is waiting", async () => {
  const { privateKey } = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
  const session = new BrowserSession({
    id: "browser",
    key: privateKey,
    deviceId: "fiction",
    libraryId: "reader",
  });
  const login = Promise.withResolvers<void>(),
    checked = Promise.withResolvers<void>(),
    finish = Promise.withResolvers<void>(),
    renew = Promise.withResolvers<void>();
  let logins = 0,
    visits = 0;
  vi.stubGlobal("location", { origin: "http://localhost:5173" });
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    if (url === "/api/browser/challenge")
      return Response.json({ nonce: "fixture" });
    if (url === "/api/browser/login") {
      if (++logins === 2) {
        login.resolve();
        await renew.promise;
      }
      return Response.json({
        libraryId: "reader",
        accessToken: "fixture-" + logins,
        expiresAt: Date.now() + 60000,
      });
    }
    if (
      new Headers(options.headers).get("authorization") === "Session fixture-1"
    )
      return Response.json({ error: "session_expired" }, { status: 401 });
    return Response.json({ accepted: true });
  });
  const request = session.request(
    "articles/fiction/summary",
    "POST",
    { depth: "brief" },
    undefined,
    async () => {
      if (++visits === 1) {
        checked.resolve();
        await finish.promise;
      }
    },
  );
  await checked.promise;
  const other = session.request("reading-depths", "POST", defaultDepths);
  await login.promise;
  finish.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  renew.resolve();
  expect(await Promise.all([request, other])).toEqual([
    { accepted: true },
    { accepted: true },
  ]);
  expect(logins).toBe(2);
  expect(visits).toBe(2);
});

it.each([false, true])(
  "orders cross-tab cache invalidation, older successes and later reconciliation (restart %s)",
  async (restart) => {
    const name = crypto.randomUUID();
    const browser = new LiveLibrary(name);
    const tab = new LiveLibrary(name);
    const a = adaptDelivery(edition() as Delivery);
    const boot = restart ? "second/" : "first/";
    const depths = async () =>
      (await browser.summaries.toArray()).map((s) => s.summary?.depth).sort();
    const held = () => ({
      sent: Promise.withResolvers<void>(),
      release: Promise.withResolvers<void>(),
    });
    const respond = (
      stamp: string,
      fail = false,
      gate?: ReturnType<typeof held>,
    ) => ({
      async request<T>(
        _path: string,
        _method?: string,
        data?: unknown,
        snapshot?: (value: string | null) => void,
      ) {
        gate?.sent.resolve();
        await gate?.release.promise;
        snapshot?.(stamp);
        if (fail)
          throw new ServiceError(
            409,
            "edition_changed",
            "The publisher updated this edition.",
          );
        return {
          revision: a.bodyHash,
          coverage: a.coverage,
          depth: (data as { depth: Depth }).depth,
          engine: qwenEngine,
          paragraphs: ["The inlet survey was affected by wind."],
          evidence: [[1]],
        } as T;
      },
    });
    const reject = held(),
      accept = held();
    try {
      await browser.articles.put(a);
      await liveStageSummary(browser, respond("first/1"), a, "essence", false);
      const stale = expect(
        liveStageSummary(
          tab,
          respond("first/2", true, reject),
          a,
          "essence",
          false,
        ),
      ).rejects.toMatchObject({ code: "edition_changed" });
      await reject.sent.promise;
      await liveStageSummary(browser, respond(boot + "3"), a, "essence", false);
      await liveStageSummary(browser, respond(boot + "4"), a, "brief", false);
      reject.release.resolve();
      await stale;
      expect(await depths()).toEqual(["brief", "essence"]);

      const delayed = expect(
        liveStageSummary(
          tab,
          respond(boot + "5", false, accept),
          a,
          "essence",
          false,
        ),
      ).rejects.toThrow(/collector changed/);
      await accept.sent.promise;
      await expect(
        liveStageSummary(browser, respond(boot + "6", true), a, "brief", false),
      ).rejects.toMatchObject({ code: "edition_changed" });
      accept.release.resolve();
      await delayed;
      expect(await depths()).toEqual([]);
      await liveStageSummary(browser, respond(boot + "7"), a, "essence", false);
      expect(await depths()).toEqual(["essence"]);
    } finally {
      reject.release.resolve();
      accept.release.resolve();
      tab.close();
      await browser.delete();
    }
  },
);

it("requires a new authority read for overlapping collector boots, including the first stamped exchange after upgrade", async () => {
  const browser = new LiveLibrary(crypto.randomUUID());
  const claim = (snapshot: Snapshot) =>
    browser.transaction("rw", browser.meta, () =>
      acceptSnapshots(browser, [{ key: "edition", snapshot }]),
    );
  try {
    expect((await claim({ serial: 0 })).accepted).toEqual([true]);
    expect((await claim({ boot: "earlier", serial: 101 })).accepted).toEqual([
      true,
    ]);
    expect((await claim({ serial: 0 })).accepted).toEqual([false]);
    expect(await claim({ boot: "current", serial: 1 })).toEqual({
      accepted: [false],
      retry: true,
    });
    expect(
      (await claim({ start: "earlier", boot: "current", serial: 2 })).accepted,
    ).toEqual([true]);
    expect(
      await claim({ start: "earlier", boot: "earlier", serial: 102 }),
    ).toEqual({ accepted: [false], retry: true });
    expect(
      (await claim({ start: "current", boot: "current", serial: 2 })).accepted,
    ).toEqual([false]);
  } finally {
    await browser.delete();
  }
});
