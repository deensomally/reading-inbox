import { it, expect, beforeEach, afterEach } from "vitest";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  defaultDepths,
  setDepth,
  type OptionalDepth,
} from "../shared/reading-preferences.ts";
import { essenceInventory } from "../service/essence-inventory.ts";
import { preparationDefaults } from "../shared/preparation.ts";
import { randomUUID } from "node:crypto";
import { Catalog } from "../service/catalog.ts";
import { feedApp } from "../service/app.ts";
import {
  notebook,
  river,
  riverProof,
  sourceUrl,
  diagram,
  lastPassage,
} from "./originals/source.ts";
import { ReadingSync } from "../service/reading-sync.ts";
import { EssenceQueue } from "../service/essence-queue.ts";
import { LocalQwen } from "../service/local-qwen.ts";
import {
  qwenEngine,
  extractPrefix,
  qwenEssenceEngine,
} from "../shared/summary.ts";
import { summaryCacheKey } from "../service/summaries.ts";
import { type Wire } from "../service/replica-link.ts";
import { localFixture } from "./ai/qwen-fixture.ts";
import { fixtureFeed, source } from "./ai/terra-fixture.ts";
import { example, rss, item } from "./feeds/publisher.ts";
import type { ReadingEdit } from "../shared/reading-sync.ts";
import { FeedError, type Download } from "../service/types.ts";

const host = "computer.example.ts.net",
  login = "owner@example.org",
  owner = "local";
const headers = {
  host,
  "x-forwarded-host": host,
  "x-forwarded-proto": "https",
  "tailscale-user-login": login,
};
let dir: string,
  home: ReturnType<typeof machine>,
  laptop: ReturnType<typeof machine>,
  now: number;
let content: string, store: boolean, offline: boolean;
let interrupt: ((wire: Wire) => boolean) | undefined;
let failBefore: typeof interrupt;
let packets: string[];
async function transmit(wire: Wire) {
  if (offline || failBefore?.(wire)) throw Error("Disconnected");
  const res = await home.app.inject({
    method: "POST",
    url: "/api/peer",
    headers,
    payload: wire,
  });
  packets.push(JSON.stringify(wire) + res.body);
  // Match privateTransport's authentication boundary, including when
  // the home process restarted but the laptop still holds a session.
  if (res.statusCode === 401)
    throw new FeedError("unpaired_replica", "Reauthenticate.", 401);
  if (res.statusCode !== 200)
    throw Error("Refused " + res.statusCode + " " + res.body);
  if (interrupt?.(wire)) throw Error("Interrupted after server commit");
  return res.json();
}
function machine(role: "home" | "laptop") {
  const calls: string[] = [];
  const download: Download = async (url) => {
    calls.push(url);
    if (url.endsWith("/river") || url.endsWith("/gauge.png")) {
      const image = url.endsWith(".png");
      return {
        url,
        aliases: [url],
        status: 200,
        headers: new Headers({
          "content-type": image ? "image/png" : "text/html",
        }),
        bytes: image ? diagram : Buffer.from(river),
      };
    }
    return {
      url,
      aliases: [url],
      status: 200,
      headers: new Headers({
        "content-type": "application/rss+xml",
        ...(!store && { "cache-control": "no-store" }),
      }),
      bytes: Buffer.from(content),
    };
  };
  mkdirSync(join(dir, role), { recursive: true });
  const db = new Catalog(join(dir, role, "feeds.sqlite"));
  const mock = localFixture();
  const app = feedApp(db, {
    download,
    proofs: new Map([riverProof]),
    readerPort: 5173,
    localQwen: { transport: mock.transport },
    now: () => now,
    jitter: () => 0,
    ...(role === "home"
      ? { tailnet: { host, login } }
      : { peerTransport: transmit }),
    hybrid: { host, owner, role },
  });
  const ai = new LocalQwen(db, mock.transport);
  const state = new ReadingSync(db);
  const admin = { authorization: "Bearer " + db.credential(owner) };
  const cmd = (action: string, code?: string) =>
    app.app.inject({
      url: "/api/browser/hybrid",
      method: "POST",
      headers: admin,
      payload: { action, code },
    });
  const a = () => db.article(owner, db.articles(owner, 1).items[0].id);
  const edit = (...edits: ReadingEdit[]) =>
    state.exchange(owner, {
      cursor: 0,
      updates: edits.map((edit) => ({ articleId: a().id, edit })),
    });
  const reads = () => edit().items.map((i) => i.edit);
  const enable = () => ai.configure(owner, true, 0, qwenEngine);
  const req = (
    depth: "brief" | "essence" | "understanding",
    cachedOnly = false,
  ) =>
    app.app.inject({
      method: "POST",
      url: "/api/articles/" + a().id + "/summary",
      headers: admin,
      payload: { depth, revision: a().revision, cachedOnly, moreDetail: true },
    });
  return {
    ...app,
    rep: app.replica!,
    db,
    calls,
    mock,
    ai,
    admin,
    cmd,
    a,
    edit,
    reads,
    enable,
    req,
  };
}
async function pair() {
  const res = await home.cmd("offer");
  expect(res.statusCode).toBe(200);
  await laptop.rep.link.join(res.json().code);
}
async function sync() {
  await laptop.rep.sync();
  expect(laptop.rep.status().issue).toBeUndefined();
  expect(laptop.rep.pending()).toBe(0);
}
const stamp = (clock = 1) => ({ op: randomUUID(), clock, at: now });
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rb-three-"));
  now = Date.UTC(2026, 11, 13);
  packets = [];
  failBefore = undefined;
  interrupt = undefined;
  offline = false;
  content = fixtureFeed();
  store = true;
  home = machine("home");
  laptop = machine("laptop");
});
afterEach(async () => {
  await laptop.app.close();
  await home.app.close();
  rmSync(dir, { recursive: true, force: true });
});
it("pairs via the documented CLI commands and code prompt with separate data directories", async () => {
  const listen = (service: typeof home) =>
    service.app.listen({ port: 0, host: "127.0.0.1" });
  const addresses = { home: await listen(home), laptop: await listen(laptop) };
  const run = (role: keyof typeof addresses, cmd: string, input = "") =>
    new Promise<string>((resolve, reject) => {
      const child = execFile(
        process.execPath,
        ["service/cli.ts", cmd],
        {
          env: {
            ...process.env,
            READING_BOX_DATA_DIR: join(dir, role),
            READING_BOX_PROFILE: owner,
            READING_BOX_PORT: new URL(addresses[role]).port,
          },
          timeout: 20000,
        },
        (err, out) => (err ? reject(err) : resolve(out)),
      );
      child.stdin?.end(input);
    });
  const { code } = JSON.parse(await run("home", "hybrid-offer"));
  await run("laptop", "hybrid-join", code + "\n");
  await sync();
  expect(JSON.parse(await run("laptop", "hybrid-status")).paired).toBe(true);
  expect(JSON.parse(await run("home", "hybrid-revoke")).paired).toBe(false);
}, 30000);

it("keeps private credentials, pairing, accounting and scheduler roles isolated through a two-way exchange", async () => {
  home.enable();
  home.db.db.exec(
    "INSERT INTO ai_usage(key,owner,month,state,micros) VALUES ('private-hold','local','2026-11','reserved',1234)",
  );
  await home.poller.subscribe(owner, example, {
    folders: ["海外", "Topics"],
    title: "Inlet",
    xmlUrl: example,
  });
  await home.poller.subscribe("other", "https://other.example.org/private");
  home.edit({ ...stamp(), field: "saved", value: true });
  expect((await home.req("essence")).statusCode).toBe(200);
  await pair();
  await sync();
  expect(laptop.db.exportOutlines(owner)).toEqual(
    home.db.exportOutlines(owner),
  );
  expect(laptop.db.subscriptions("other")).toHaveLength(0);
  expect(laptop.a()).toEqual(home.a());
  expect(laptop.reads()).toEqual(home.reads());
  expect(laptop.db.credential(owner)).not.toBe(home.db.credential(owner));
  expect(laptop.ai.settings(owner).enabled).toBe(false);
  expect((await laptop.req("essence", true)).json().evidence).toEqual([[1, 2]]);
  expect(laptop.mock.calls).toEqual([]);
  expect(laptop.calls).toEqual([]);
  expect(laptop.db.db.prepare("SELECT * FROM ai_usage").all()).toHaveLength(0);
  for (const key of [
    home.db.credential(owner),
    laptop.db.credential(owner),
    "private-hold",
    "signing-key",
    "other.example.org",
    "beta_preferences",
    "browser_devices",
    "ai_usage",
  ])
    expect(packets.join("")).not.toContain(key);
  offline = true;
  laptop.enable();
  expect((await laptop.req("brief")).statusCode).toBe(200);
  expect(laptop.mock.calls).toEqual(["brief", "review"]);
  laptop.edit(
    { ...stamp(), field: "archived", value: true },
    {
      ...stamp(),
      field: "progress",
      opened: true,
      deepest: "brief",
      publisherOpened: false,
    },
    {
      ...stamp(),
      field: "position",
      stage: "brief",
      top: 72,
      fraction: 0.5,
      revision: laptop.a().revision,
    },
  );
  home.edit({ ...stamp(2), field: "saved", value: false });
  offline = false;
  await sync();
  await sync();
  expect(home.reads()).toEqual(expect.arrayContaining(laptop.reads()));
  expect(home.reads()).toHaveLength(4);
  expect(home.reads()).toContainEqual(
    expect.objectContaining({ field: "saved", value: false }),
  );
  expect((await home.req("brief", true)).json().evidence).toEqual([[1, 2, 3]]);
  expect(home.mock.calls).toEqual(["essence", "review"]);
  expect(home.db.db.prepare("SELECT micros FROM ai_usage").get()!.micros).toBe(
    1234,
  );
}, 30000);
it("resumes a paged bootstrap and a lost push acknowledgement after restarting both installations", async () => {
  content = rss(
    Array.from({ length: 95 }, (_, i) =>
      item("post" + i, "/p" + i, "Title " + i),
    ).join(""),
  );
  await home.poller.subscribe(owner, example);
  await pair();
  interrupt = (w) =>
    w.action === "exchange" &&
    w.op.action === "pull" &&
    w.op.topic === "deny" &&
    w.op.cursor > 0;
  await laptop.rep.sync();
  expect(laptop.rep.status().issue).toBeDefined();
  expect(laptop.db.articles(owner, 100).items).toHaveLength(40);
  await laptop.app.close();
  laptop = machine("laptop");
  interrupt = undefined;
  await sync();
  expect(laptop.db.articles(owner, 100).items).toHaveLength(95);
  laptop.edit({ ...stamp(), field: "saved", value: true });
  interrupt = (w) => w.action === "exchange" && w.op.action === "push";
  await laptop.rep.sync();
  expect(laptop.rep.pending()).toBe(1);
  const high = home.rep.head();
  await laptop.app.close();
  await home.app.close();
  home = machine("home");
  laptop = machine("laptop");
  interrupt = undefined;
  await sync();
  await sync();
  expect(home.rep.head()).toBe(high);
  expect(home.reads()).toEqual(laptop.reads());
  expect(home.db.articles(owner, 100).items).toHaveLength(95);
}, 30000);
it.each([
  "no competing edit",
  "rejected first upload",
  "home revision",
  "home revert",
  "no-store",
] as const)(
  "reconciles a newer offline edition after a lost article acknowledgement with %s",
  async (scenario) => {
    await home.poller.subscribe(owner, example);
    await pair();
    await sync();
    const r0 = laptop.a();
    const refresh = async (machine: typeof home, text: string) => {
      now += 3600000;
      content = fixtureFeed(r0.title, [text, ...source.slice(1)]);
      if (machine === laptop) await laptop.rep.refresh(r0.feedId);
      else await home.poller.refresh(owner, r0.feedId);
    };
    offline = true;
    const first = "Three gauges recorded higher water on Monday.";
    await refresh(laptop, first);
    const r1 = laptop.a();
    expect(r1.paragraphs[0]).toBe(first);
    if (scenario === "rejected first upload")
      await refresh(
        home,
        "The home collector edited this before the first upload.",
      );
    const winner = scenario === "rejected first upload" ? home.a() : r1;
    offline = false;
    interrupt = (w) =>
      w.action === "exchange" &&
      w.op.action === "push" &&
      w.op.topic === "article";
    await laptop.rep.sync();
    expect(laptop.rep.status().issue).toBeDefined();
    expect(home.a().revision).toBe(winner.revision);
    expect(laptop.rep.pending()).toBe(1);
    interrupt = undefined;
    offline = true;
    if (scenario === "no competing edit") {
      await laptop.app.close();
      await home.app.close();
      home = machine("home");
      laptop = machine("laptop");
    }
    const second = "Four gauges recorded higher water on Monday.";
    await refresh(laptop, second);
    const r2 = laptop.a();
    expect(r2.paragraphs[0]).toBe(second);
    expect(laptop.rep.remote("article", r0.id).base).toBe(r0.revision);
    if (
      scenario !== "no competing edit" &&
      scenario !== "rejected first upload"
    ) {
      store = scenario !== "no-store";
      await refresh(home, "A correction from the home collector.");
      if (scenario === "home revert") {
        await refresh(home, first);
        expect(home.a().revision).toBe(r1.revision);
      }
    }
    const expected = scenario === "no competing edit" ? r2 : home.a();
    if (scenario === "no-store")
      expect(expected.permissions.retain).toBe(false);
    offline = false;
    await sync();
    const head = home.rep.head();
    await sync();
    expect(home.rep.head()).toBe(head);
    for (const m of [home, laptop]) {
      expect(m.a().paragraphs).toEqual(expected.paragraphs);
      expect(m.a().revision).toBe(expected.revision);
      expect(m.db.articles(owner, 10).items).toHaveLength(1);
    }
  },
  30000,
);
it("maps simultaneous feed discoveries, unions folders and resolves stale re-subscription and conflicting flags", async () => {
  await pair();
  for (const [i, m] of [home, laptop].entries()) {
    now += 1000;
    await m.poller.subscribe(owner, example, {
      title: "Shared",
      folders: ["Folder " + i],
      xmlUrl: example,
    });
    m.edit({ ...stamp(), field: "saved", value: !i });
    m.enable();
    await m.req("brief");
  }
  expect(home.a().id).not.toEqual(laptop.a().id);
  await sync();
  await sync();
  for (const m of [home, laptop]) {
    expect(m.db.exportOutlines(owner)).toHaveLength(2);
    expect(m.db.articles(owner, 10).items).toHaveLength(1);
    expect(m.reads()[0]).toMatchObject({ value: false });
    expect((await m.req("brief", true)).statusCode).toBe(200);
    expect(m.mock.calls).toEqual(["brief", "review"]);
  }
  home.db.unsubscribe(owner, home.a().feedId);
  await laptop.poller.subscribe(owner, example, {
    title: "Extra",
    folders: ["Extra"],
    xmlUrl: example,
  });
  await sync();
  expect(laptop.db.subscriptions(owner)[0].active).toBe(false);
  now += 3600000;
  await laptop.poller.subscribe(owner, example);
  await sync();
  expect(home.db.subscriptions(owner)[0].active).toBe(true);
}, 30000);
it("allows disconnected refresh, keeps rolled-off articles and applies revision and no-store restrictions before stale caches", async () => {
  await home.poller.subscribe(owner, example);
  await pair();
  await sync();
  laptop.enable();
  offline = true;
  now += 3600000;
  content = fixtureFeed("Revised", source).replace(
    "</channel>",
    item("solo", "/solo", "Only seen away") + "</channel>",
  );
  await laptop.rep.refresh(laptop.a().feedId);
  expect(laptop.calls).toHaveLength(1);
  offline = false;
  await sync();
  expect(home.db.articles(owner, 100).items.map((a) => a.title)).toContain(
    "Only seen away",
  );
  const a = home.db
    .articles(owner, 100)
    .items.find((a) => a.title === "Revised")!;
  expect(a).toBeDefined();
  const result = await laptop.ai.request(owner, a.id, a.revision, "brief");
  expect(result.evidence.length).toBe(1);
  now += 3600000;
  store = false;
  content = fixtureFeed("Revised");
  await home.poller.refresh(owner, a.feedId);
  await sync();
  for (const m of [home, laptop]) {
    expect(m.db.article(owner, a.id).paragraphs).toEqual([]);
    expect(m.db.db.prepare("SELECT * FROM ai_cache").all()).toHaveLength(0);
  }
}, 30000);
it("rejects the wrong user, local peer calls, replayed pairing and revoked credentials", async () => {
  const code = (await home.cmd("offer")).json().code;
  const request = (h: Record<string, string>) =>
    home.app.inject({
      method: "POST",
      url: "/api/peer",
      headers: h,
      payload: { action: "challenge", client: laptop.rep.config.id },
    });
  expect(
    (await request({ ...headers, "tailscale-user-login": "outsider" }))
      .statusCode,
  ).toBe(403);
  expect((await request({ host: "localhost:5173" })).statusCode).toBe(403);
  await laptop.rep.link.join(code);
  await expect(laptop.rep.link.join(code)).rejects.toThrow();
  await sync();
  await home.cmd("revoke");
  await laptop.rep.sync();
  expect(laptop.rep.status().issue).toBeDefined();
  expect(
    (
      await home.app.inject({
        method: "POST",
        url: "/api/browser/hybrid",
        headers,
        payload: { action: "offer" },
      })
    ).statusCode,
  ).toBe(401);
}, 30000);
it("bounds snapshot confirmations to active subscriptions of the paired owner", async () => {
  const own = (await home.poller.subscribe(owner, example)).subscription.id;
  const other = (await home.poller.subscribe("other", example)).subscription.id;
  await pair();
  await sync();
  expect(packets.join("")).not.toContain("checkSnapshots");
  const check = (ids: string[]) =>
    laptop.rep.link.call({
      action: "head",
      complete: true,
      checkSnapshots: ids.map((id) => ({ id, collected: false })),
    });
  expect(await check([own, other])).toMatchObject({
    completedSnapshots: [own],
  });
  await expect(check(["invalid"])).rejects.toThrow("Refused 409");
  await expect(
    check(Array.from({ length: 257 }, () => randomUUID())),
  ).rejects.toThrow("Refused 409");
  home.db.unsubscribe(owner, own);
  expect(await check([own])).toMatchObject({ completedSnapshots: [] });
}, 30000);
it("does not allow a populated catalog to be silently made a laptop", async () => {
  const existing = new Catalog(":memory:");
  const ordinary = feedApp(existing, {
    localQwen: {},
    download: async (url) => ({
      url,
      aliases: [url],
      status: 200,
      headers: new Headers(),
      bytes: Buffer.from(fixtureFeed()),
    }),
  });
  await ordinary.poller.subscribe(owner, example);
  expect(() =>
    feedApp(existing, {
      localQwen: {},
      hybrid: { owner, host, role: "laptop" },
    }),
  ).toThrow("empty library");
  expect(existing.articles(owner, 5).items).toHaveLength(1);
  await ordinary.app.close();
});
it("retains the reviewed formatted final passage, then purges it after a publisher withdrawal even across a restart", async () => {
  content = notebook;
  await home.poller.subscribe(owner, sourceUrl);
  await home.poller.original(owner, home.a().id);
  expect(home.a().paragraphs.at(-1)).toContain(lastPassage);
  await pair();
  await sync();
  expect(laptop.a().document).toEqual(home.a().document);
  expect(laptop.a().paragraphs.at(-1)).toContain(lastPassage);
  laptop.edit({ ...stamp(), field: "saved", value: true });
  now += 3600000;
  content =
    '<feed xmlns="http://www.w3.org/2005/Atom" xmlns:at="http://purl.org/atompub/tombstones/1.0"><title>River Notebook</title><at:deleted-entry ref="urn:notebook:river"/></feed>';
  await home.poller.refresh(owner, home.a().feedId);
  await sync();
  await laptop.app.close();
  laptop = machine("laptop");
  now += 3600000;
  content = notebook;
  await laptop.poller.refresh(owner, laptop.a().feedId);
  await sync();
  for (const m of [home, laptop]) {
    expect(m.a().withdrawn).toBe(true);
    expect(m.a().paragraphs).toEqual([]);
    expect(m.a().document).toBeUndefined();
    expect(m.reads()[0]).toMatchObject({ field: "saved", value: true });
  }
}, 30000);
it("joins connected cache misses and keeps one elected result for different accepted offline drafts", async () => {
  home.enable();
  laptop.enable();
  await home.poller.subscribe(owner, example);
  await pair();
  await sync();
  expect((await home.req("brief")).statusCode).toBe(200);
  expect((await laptop.req("brief")).statusCode).toBe(200);
  expect(laptop.mock.calls).toHaveLength(0);
  offline = true;
  laptop.mock.data.point.text = "The wind could explain higher inlet readings.";
  expect((await laptop.req("essence")).statusCode).toBe(200);
  expect((await home.req("essence")).statusCode).toBe(200);
  offline = false;
  await sync();
  await sync();
  expect((await laptop.req("essence", true)).json()).toEqual(
    (await home.req("essence", true)).json(),
  );
  expect(laptop.rep.status().alternates).toBe(1);
  expect(home.rep.status().alternates).toBe(1);
  expect(laptop.mock.calls).toEqual(["essence", "review"]);
}, 30000);
it("queues genuine offline discoveries at home after cache exchange and never regenerates a laptop Essence", async () => {
  home.enable();
  await pair();
  const queue = new EssenceQueue(home.db, home.ai, () => now);
  offline = true;
  await laptop.poller.subscribe(owner, example);
  offline = false;
  await sync();
  now += 120001;
  await queue.tick();
  expect(home.mock.calls).toEqual([]);
  expect(home.db.arrivals.origin(home.a().id)).toEqual({
    initial: true,
    fresh: false,
  });
  offline = true;
  now += 3600000;
  content = fixtureFeed("Revised inlet report", [
    ...source,
    "The harbour is scheduled for another survey.",
  ]);
  await laptop.rep.refresh(laptop.a().feedId);
  offline = false;
  await sync();
  await queue.tick();
  expect(home.mock.calls).toEqual([]);
  now += 120001;
  await queue.tick();
  expect(home.mock.calls).toEqual(["essence", "review"]);
  await sync();
  expect((await laptop.req("essence", true)).statusCode).toBe(200);
  laptop.enable();
  offline = true;
  now += 3600000;
  content = fixtureFeed("Latest inlet report");
  await laptop.rep.refresh(laptop.a().feedId);
  expect((await laptop.req("essence")).statusCode).toBe(200);
  expect(laptop.mock.calls).toEqual(["essence", "review"]);
  offline = false;
  await sync();
  expect(home.a().title).toBe("Latest inlet report");
  now += 120001;
  await queue.tick();
  expect(queue.previews(owner, [home.a().id])).toHaveLength(1);
  expect(home.mock.calls).toEqual(["essence", "review"]);
  await sync();
  await queue.tick();
  expect(home.mock.calls).toHaveLength(2);
}, 30000);
it("preserves 71 existing feeds and their history, keeps inactive subscriptions inactive and never backfills from a sync", async () => {
  for (let i = 0; i < 73; i++) {
    const f = await home.poller.subscribe(owner, example + "/" + i);
    if (i >= 71) home.db.unsubscribe(owner, f.subscription.id);
  }
  await pair();
  await sync();
  expect(laptop.db.subscriptions(owner).filter((f) => f.active)).toHaveLength(
    71,
  );
  expect(laptop.db.articles(owner, 100).items).toHaveLength(73);
  expect(laptop.calls).toHaveLength(0);
  expect(
    laptop.db.db.prepare("SELECT 1 FROM essence_jobs WHERE change_seq>0").get(),
  ).toBeUndefined();
  const a = laptop.a();
  const feed = home.db.subscriptions(owner).find((f) => f.active)!;
  const prior = home.calls.length;
  now += 3600000;
  await laptop.rep.refresh(feed.id);
  expect(home.calls).toHaveLength(prior + 1);
  expect(laptop.calls).toHaveLength(0);
  expect(laptop.db.article(owner, a.id).title).toBe(a.title);
}, 30000);
it("preserves an in-flight laptop edit, drains it on retry and replays a snapshot without resetting state or caches", async () => {
  await home.poller.subscribe(owner, example);
  await pair();
  await sync();
  home.edit({ ...stamp(), field: "archived", value: true });
  interrupt = (w) => {
    if (
      w.action === "exchange" &&
      w.op.action === "pull" &&
      w.op.topic === "extra"
    ) {
      interrupt = undefined;
      laptop.edit({ ...stamp(), field: "saved", value: true });
    }
    return false;
  };
  await laptop.rep.sync();
  expect(laptop.rep.status().issue).toContain("newer edit");
  expect(laptop.rep.pending()).toBe(1);
  await sync();
  laptop.enable();
  await laptop.req("brief");
  laptop.rep.rescan();
  await sync();
  await sync();
  expect(home.reads()).toHaveLength(2);
  expect(laptop.reads()).toHaveLength(2);
  expect((await home.req("brief", true)).statusCode).toBe(200);
  expect(laptop.db.articles(owner, 100).items).toHaveLength(1);
  expect(laptop.mock.calls).toEqual(["brief", "review"]);
}, 30000);
it("does not allow an offline revision to undo a storage ban and keeps browser pairing separate from service revocation", async () => {
  await home.poller.subscribe(owner, example);
  await pair();
  await sync();
  const pairings = await home.app.inject({
    method: "POST",
    url: "/api/browser/laptop-code",
    headers: home.admin,
  });
  expect(pairings.statusCode).toBe(200);
  now += 3600000;
  content = fixtureFeed("Unseen edit");
  await laptop.poller.refresh(owner, laptop.a().feedId);
  laptop.enable();
  await laptop.req("brief");
  store = false;
  content = fixtureFeed("Restricted");
  await home.poller.refresh(owner, home.a().feedId);
  await sync();
  await sync();
  for (const m of [laptop, home]) {
    expect(m.a().permissions.retain).toBe(false);
    expect(m.a().paragraphs).toEqual([]);
    expect(m.db.db.prepare("SELECT * FROM ai_cache").all()).toEqual([]);
  }
  await home.cmd("revoke");
  expect(
    (
      await home.app.inject({
        method: "POST",
        url: "/api/browser/laptop-code",
        headers: home.admin,
      })
    ).statusCode,
  ).toBe(200);
}, 30000);
it("forwards bounded laptop demand to home without a second worker, then replicates a reviewed Essence", async () => {
  await home.poller.subscribe(owner, example);
  await pair();
  await sync();
  home.enable();
  laptop.enable();
  const prep = home.rep.preparation!;
  prep.configure(owner, { ...preparationDefaults, history: true });
  const a = laptop.a();
  const message = {
    view: randomUUID(),
    extend: false,
    editions: [{ id: a.id, revision: a.revision }],
  };
  const request = (payload: object) =>
    laptop.app.inject({
      method: "POST",
      url: "/api/preparation/window",
      headers: laptop.admin,
      payload,
    });
  expect(
    (
      await laptop.app.inject({
        headers: laptop.admin,
        url: "/api/preparation/window",
      })
    ).json(),
  ).toMatchObject({ active: true, initial: 50, batch: 25 });
  expect(
    (
      await laptop.app.inject({
        method: "POST",
        headers: laptop.admin,
        url: "/api/preparation",
        payload: {
          options: preparationDefaults,
          expected: preparationDefaults,
        },
      })
    ).statusCode,
  ).toBe(403);
  packets = [];
  expect((await request(message)).json()).toEqual({ positions: [0] });
  expect(packets.join("")).toContain('"action":"prepare"');
  expect(packets.join("")).not.toContain(source[0]);
  // Another paired reader sees the same edition. Both demands share one job.
  await prep.demand(owner, { ...message, view: randomUUID() });
  await laptop.rep.preparation!.work();
  expect(laptop.mock.calls).toEqual([]);
  await prep.work();
  expect(home.mock.calls).toEqual(["essence", "review"]);
  await sync();
  await sync();
  const previews = await laptop.app.inject({
    method: "POST",
    url: "/api/inbox-essences",
    headers: laptop.admin,
    payload: { ids: [a.id] },
  });
  expect(previews.json()).toMatchObject([
    {
      id: a.id,
      summary: { depth: "essence", evidence: [[1, 2]], revision: a.revision },
    },
  ]);
  expect(
    (
      await laptop.app.inject({
        url: "/api/essence-index",
        headers: laptop.admin,
      })
    ).json().items,
  ).toEqual(previews.json());
  expect((await laptop.req("essence", true)).statusCode).toBe(200);
  expect(laptop.mock.calls).toEqual([]);
  expect(home.rep.status().pending).toBe(0);
  offline = true;
  await expect(laptop.rep.forwardWindow(message)).rejects.toThrow();
  expect(laptop.rep.pending()).toBe(0);
  await laptop.rep.preparation!.work();
  expect(laptop.mock.calls).toEqual([]);
  offline = false;
  await sync();
  expect(home.mock.calls).toHaveLength(2);
}, 30000);

it("rejects a delayed browser hint after a laptop withdrawal that has not yet been uploaded", async () => {
  await home.poller.subscribe(owner, example);
  await pair();
  await sync();
  home.enable();
  laptop.enable();
  const prep = home.rep.preparation!;
  prep.configure(owner, { ...preparationDefaults, history: true });
  const old = laptop.a(),
    message = {
      view: randomUUID(),
      extend: false,
      editions: [{ id: old.id, revision: old.revision }],
    };
  expect(await laptop.rep.forwardWindow(message)).toEqual({ positions: [0] });
  laptop.db.withdrawPeer(old.feedId, "inlet");
  expect(laptop.a().withdrawn).toBe(true);
  expect(home.a().withdrawn).toBe(false);
  expect(await laptop.rep.forwardWindow(message)).toEqual({ positions: [] });
  await prep.work();
  expect(home.mock.calls).toEqual([]);
  expect(laptop.mock.calls).toEqual([]);
});

function choose(m: typeof home, depth: OptionalDepth, enabled: boolean) {
  const preferences = m.db.depths;
  return preferences.exchange(
    owner,
    setDepth(preferences.read(owner), depth, enabled),
  );
}
it("merges separate offline depth edits after restart and a lost handshake with no article edits or activation", async () => {
  await pair();
  await sync();
  home.enable();
  const install = home.ai.settings(owner);
  offline = true;
  choose(home, "brief", false);
  choose(laptop, "understanding", true);
  await laptop.rep.sync();
  expect(laptop.rep.status().issue).toBeTruthy();
  await laptop.app.close();
  laptop = machine("laptop");
  expect(laptop.db.depths.read(owner).understanding.enabled).toBe(true);
  offline = false;
  interrupt = (w) => w.action === "exchange" && w.op.action === "head";
  await laptop.rep.sync();
  expect(laptop.rep.status().issue).toBeTruthy();
  interrupt = undefined;
  await home.app.close();
  home = machine("home");
  await sync();
  await sync();
  const desired = {
    brief: { enabled: false, clock: 1 },
    understanding: { enabled: true, clock: 1 },
  };
  expect(home.db.depths.read(owner)).toEqual(desired);
  expect(laptop.db.depths.read(owner)).toEqual(desired);
  expect(home.db.depths.read("other")).toEqual(defaultDepths);
  expect(home.ai.settings(owner)).toEqual(install);
  expect(laptop.ai.settings(owner).enabled).toBe(false);
  expect(laptop.mock.calls).toEqual([]);
  expect(home.mock.calls).toEqual([]);
  choose(laptop, "brief", true);
  choose(home, "understanding", false);
  await sync();
  expect(laptop.db.depths.read(owner)).toEqual(home.db.depths.read(owner));
  expect(home.db.depths.read(owner)).toEqual({
    brief: { enabled: true, clock: 2 },
    understanding: { enabled: false, clock: 2 },
  });
}, 30000);

it.each(["disabled", "changed interval", "lost reply"])(
  "checks the laptop request clock with home before inference (%s)",
  async (scenario) => {
    await home.poller.subscribe(owner, example);
    await pair();
    await sync();
    laptop.enable();
    choose(home, "brief", false);
    if (scenario === "changed interval") choose(home, "brief", true);
    if (scenario === "lost reply")
      interrupt = (w) => w.action === "exchange" && w.op.action === "claim";
    const refused = await laptop.req("brief");
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toBe("depth_disabled");
    expect(laptop.db.depths.read(owner)).toEqual(home.db.depths.read(owner));
    expect(laptop.mock.calls).toEqual([]);
    expect(home.mock.calls).toEqual([]);
  },
  30000,
);

it("cancels in-flight laptop generation and permits a new explicit request after re-enabling without waiting for an old claim", async () => {
  await home.poller.subscribe(owner, example);
  await pair();
  await sync();
  home.enable();
  laptop.enable();
  laptop.mock.data.change = () => {
    choose(laptop, "brief", false);
  };
  expect((await laptop.req("brief")).json().error).toBe("depth_disabled");
  expect(laptop.mock.calls).toEqual(["brief"]);
  await sync();
  expect((await home.req("brief")).json().error).toBe("depth_disabled");
  choose(home, "brief", true);
  await sync();
  expect((await home.req("brief")).statusCode).toBe(200);
  expect((await laptop.req("brief")).statusCode).toBe(200);
  expect(home.mock.calls).toEqual(["brief", "review"]);
  expect(laptop.mock.calls).toEqual(["brief"]);
}, 30000);

const issues = (count: number, start = 0) =>
  rss(
    Array.from({ length: count }, (_, i) => {
      const n = start + i;
      return (
        "<item><guid>issue-" +
        n +
        "</guid><title>Inlet " +
        n +
        "</title><link>/issue-" +
        n +
        "</link><description><![CDATA[<p>" +
        source.join("</p><p>") +
        "</p><p>Station " +
        n +
        "</p>]]></description></item>"
      );
    }).join(""),
  );
it.each([1, 2])(
  "an interrupted laptop subscription before article page %i stays historical across home restart, poll and retry",
  async (page) => {
    home.enable();
    await pair();
    content = issues(43);
    await laptop.poller.subscribe(owner, example);
    let sent = 0;
    failBefore = (w) =>
      w.action === "exchange" &&
      w.op.action === "push" &&
      w.op.topic === "article" &&
      ++sent === page;
    await laptop.rep.sync();
    expect(laptop.rep.status().issue).toBeTruthy();
    expect(home.db.articles(owner, 100).items).toHaveLength((page - 1) * 40);
    failBefore = undefined;
    await home.app.close();
    home = machine("home");
    const poll = async () => {
      now += 3600000;
      await home.poller.refresh(owner, home.db.find(owner, example)!.id);
    };
    await poll();
    await sync();
    await sync();
    now += 120001;
    const queue = new EssenceQueue(home.db, home.ai, () => now);
    await queue.tick();
    const inventory = await essenceInventory(home.db.db, owner, now);
    expect(inventory.status).toMatchObject({
      total: 43,
      eligible: 43,
      queued: 0,
    });
    expect(inventory.arrivals.excludedInitial).toBe(43);
    expect(home.mock.calls).toEqual([]);
    content = issues(44);
    await poll();
    await queue.tick();
    expect(home.mock.calls).toEqual(["essence", "review"]);
  },
  30000,
);

it.each([true, false])(
  "does not use unrelated article counts to end a reactivation snapshot (cooldown %s)",
  async (cooldown) => {
    home.enable();
    content = issues(5);
    const f = await home.poller.subscribe(owner, example);
    home.db.unsubscribe(owner, f.subscription.id);
    await pair();
    if (!cooldown) {
      failBefore = (w) =>
        w.action === "exchange" &&
        w.op.action === "pull" &&
        w.op.topic === "article";
      await laptop.rep.sync();
      expect(laptop.rep.status().issue).toBeTruthy();
      failBefore = undefined;
      now += 3600000;
    } else await sync();
    content = issues(2, 5);
    const reactivated = await laptop.poller.subscribe(owner, example);
    if (cooldown) {
      expect(reactivated.status).toBe("cooldown");
      await sync();
      now += 3600000;
      await laptop.poller.refresh(owner, laptop.db.find(owner, example)!.id);
    }
    failBefore = (w) =>
      w.action === "exchange" &&
      w.op.action === "push" &&
      w.op.topic === "article";
    await laptop.rep.sync();
    expect(laptop.rep.status().issue).toBeTruthy();
    failBefore = undefined;
    now += 3600000;
    await home.poller.refresh(owner, f.subscription.id);
    await sync();
    now += 120001;
    const queue = new EssenceQueue(home.db, home.ai, () => now);
    await queue.tick();
    expect(home.mock.calls).toEqual([]);
    expect(
      (await essenceInventory(home.db.db, owner, now)).arrivals.excludedInitial,
    ).toBe(7);
    content = issues(3, 5);
    now += 3600000;
    await home.poller.refresh(owner, f.subscription.id);
    await queue.tick();
    expect(home.mock.calls).toEqual(["essence", "review"]);
  },
  30000,
);

it.each([true, false])(
  "losing the claim acknowledgement reuses a home reading or renews the same claim (cached %s)",
  async (cached) => {
    await home.poller.subscribe(owner, example);
    await pair();
    await sync();
    home.enable();
    laptop.enable();
    if (cached) expect((await home.req("brief")).statusCode).toBe(200);
    for (const machine of [laptop, home]) {
      choose(machine, "brief", false);
      choose(machine, "brief", true);
    }
    let dropped = false;
    interrupt = (w) => {
      if (!dropped && w.action === "exchange" && w.op.action === "claim")
        return (dropped = true);
      return false;
    };
    expect((await laptop.req("brief")).statusCode).toBe(200);
    expect(dropped).toBe(true);
    expect(laptop.mock.calls).toEqual(cached ? [] : ["brief", "review"]);
    expect(home.mock.calls).toEqual(cached ? ["brief", "review"] : []);
  },
  30000,
);

it("a separate profile cannot start a configured laptop's exchange by changing reading depths", async () => {
  await pair();
  await sync();
  const count = packets.length;
  const res = await laptop.app.inject({
    method: "POST",
    url: "/api/reading-depths",
    headers: { authorization: "Bearer " + laptop.db.credential("other") },
    payload: setDepth(defaultDepths, "understanding", true),
  });
  expect(res.statusCode).toBe(200);
  expect(laptop.db.depths.read("other").understanding.enabled).toBe(true);
  expect(laptop.rep.status().syncing).toBe(false);
  expect(packets).toHaveLength(count);
  expect(home.db.depths.read(owner)).toEqual(defaultDepths);
}, 30000);

it("checks a changed home preference after a lost handshake for a new unsynchronised laptop edition", async () => {
  await pair();
  await sync();
  laptop.enable();
  await laptop.poller.subscribe(owner, example);
  expect(home.db.articles(owner, 1).items).toHaveLength(0);
  choose(home, "brief", false);
  let heads = 0;
  interrupt = (w) =>
    w.action === "exchange" && w.op.action === "head" && ++heads === 1;
  const result = await laptop.req("brief");
  expect(heads).toBe(2);
  expect(result.json().error).toBe("depth_disabled");
  expect(laptop.db.depths.read(owner)).toEqual(home.db.depths.read(owner));
  expect(laptop.mock.calls).toEqual([]);
  expect(home.mock.calls).toEqual([]);
}, 30000);

it("routes explicit laptop batches to home, survives a lost reply and shares each verified result without laptop inference", async () => {
  await home.poller.subscribe(owner, example);
  await pair();
  await sync();
  home.enable();
  laptop.enable();
  const prep = home.rep.preparation!;
  prep.configure(owner, { ...preparationDefaults, paused: true });
  const { id, revision } = laptop.a();
  const editions = [{ id, revision }];
  const payload = {
    action: "start",
    id: randomUUID(),
    previous: null,
    size: 5,
    editions,
  };
  const post = (body: object) =>
    laptop.app.inject({
      method: "POST",
      url: "/api/preparation/batch",
      headers: laptop.admin,
      payload: body,
    });
  const status = () =>
    laptop.app.inject({ url: "/api/preparation/batch", headers: laptop.admin });
  expect((await post({ ...payload, size: 30 })).statusCode).toBe(400);
  expect(
    (await post({ ...payload, search: "Do not forward me." })).statusCode,
  ).toBe(400);
  expect(
    (await home.app.inject({ url: "/api/preparation/batch" })).statusCode,
  ).toBe(401);
  offline = true;
  expect((await post(payload)).statusCode).toBe(503);
  expect(prep.manual.status(owner).batch).toBeUndefined();
  offline = false;
  expect((await post({ action: "scan", editions })).json().positions).toEqual([
    0,
  ]);
  expect(
    (
      await post({
        action: "scan",
        editions: [{ id, revision: "0".repeat(64) }],
      })
    ).json().positions,
  ).toEqual([]);
  interrupt = (w) =>
    w.action === "exchange" &&
    w.op.action === "manual" &&
    w.op.command.action === "start";
  expect((await post(payload)).statusCode).toBe(503);
  interrupt = undefined;
  const initial = prep.manual.status(owner);
  expect(initial.batch).toMatchObject({
    id: payload.id,
    phase: "queued",
    requested: 5,
    selected: 1,
  });
  expect((await status()).json()).toEqual(initial);
  expect((await post(payload)).json()).toEqual(initial);
  await laptop.rep.preparation!.work();
  await prep.work();
  expect((await status()).json().batch).toMatchObject({
    id: payload.id,
    phase: "completed",
    ready: 1,
    processed: 1,
  });
  await sync();
  await sync();
  expect((await laptop.req("essence", true)).statusCode).toBe(200);
  expect((await post({ ...payload, id: randomUUID() })).json().batch.id).toBe(
    payload.id,
  );
  await prep.work();
  expect(home.mock.calls).toEqual(["essence", "review"]);
  expect(laptop.mock.calls).toEqual([]);
  expect(laptop.rep.preparation!.manual.status(owner).batch).toBeUndefined();
  expect(laptop.db.db.prepare("SELECT count(*) n FROM ai_usage").get()!.n).toBe(
    0,
  );
});
it.each([true, false])(
  "removes a publication, optionally archives and synchronises only that field, including a lost acknowledgement (archive %s)",
  async (archive) => {
    await home.poller.subscribe(owner, example);
    await pair();
    await sync();
    laptop.enable();
    await laptop.req("essence");
    const a = laptop.a();
    laptop.edit(
      { ...stamp(), field: "saved", value: true },
      {
        ...stamp(),
        field: "progress",
        opened: true,
        publisherOpened: false,
        lastStage: "essence",
        deepest: "essence",
      },
      {
        ...stamp(),
        field: "position",
        stage: "essence",
        revision: a.revision,
        top: 108,
      },
      { ...stamp(), field: "archived", value: false },
    );
    await sync();
    const payload = { operation: randomUUID(), archive };
    const remove = () =>
      laptop.app.inject({
        method: "POST",
        url: "/api/subscriptions/" + a.feedId + "/remove",
        headers: laptop.admin,
        payload,
      });
    expect((await remove()).statusCode).toBe(200);
    await sync();
    for (const machine of [home, laptop]) {
      expect(machine.db.get(owner, machine.a().feedId).active).toBe(0);
      expect(machine.a().paragraphs).toEqual(a.paragraphs);
      expect(machine.reads()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field: "saved", value: true }),
          expect.objectContaining({ field: "progress", deepest: "essence" }),
          expect.objectContaining({ field: "position", top: 108 }),
          expect.objectContaining({ field: "archived", value: archive }),
        ]),
      );
      expect((await machine.req("essence", true)).statusCode).toBe(200);
    }
    home.edit({ ...stamp(4), field: "archived", value: false });
    await sync();
    expect((await remove()).statusCode).toBe(200);
    await sync();
    expect(laptop.reads()).toContainEqual(
      expect.objectContaining({ field: "archived", value: false, clock: 4 }),
    );
  },
);

it.each(["home", "laptop"])(
  "replaces an obsolete %s source extract with the peer's generated advisory Essence",
  async (stale) => {
    await home.poller.subscribe(owner, example);
    await pair();
    await sync();
    const text = "Wind may explain the higher inlet measurements.";
    const extract = extractPrefix + "“" + source[0] + "”";
    for (const [role, m] of Object.entries({ home, laptop })) {
      const a = m.a();
      const key = summaryCacheKey(
        owner,
        a.id,
        a.revision,
        a,
        "essence",
        qwenEssenceEngine,
      );
      const summary = {
        depth: "essence",
        revision: a.revision,
        coverage: a.coverage,
        engine: qwenEssenceEngine,
        paragraphs: [stale === role ? extract : text],
        evidence: [[1, 2]],
        ...(stale !== role && { advisory: true }),
      };
      m.db.db
        .prepare("INSERT OR REPLACE INTO ai_cache VALUES(?,?,?,?)")
        .run(key, a.id, a.revision, JSON.stringify(summary));
    }
    packets = [];
    await sync();
    await sync();
    expect(packets.join("")).not.toContain(extractPrefix);
    for (const m of [home, laptop]) {
      const response = await m.req("essence", true);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        paragraphs: [text],
        advisory: true,
        evidence: [[1, 2]],
      });
      expect(m.rep.status().alternates).toBe(0);
      expect(m.mock.calls).toEqual([]);
    }
  },
);
