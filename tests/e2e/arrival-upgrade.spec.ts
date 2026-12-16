import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Catalog } from "../../service/catalog.ts";
import { feedApp } from "../../service/app.ts";
import { LocalQwen } from "../../service/local-qwen.ts";
import { EssenceQueue } from "../../service/essence-queue.ts";
import { essenceInventory } from "../../service/essence-inventory.ts";
import { qwenEngine } from "../../shared/summary.ts";
import { extractRelease } from "../upgrade/preview.ts";
import { localFixture } from "../ai/qwen-fixture.ts";
import { source } from "../ai/terra-fixture.ts";
import { example, rss } from "../feeds/publisher.ts";

// Use the same released code as the PWA upgrade journey. Do not listen on
// a port or start any timers. Control every publisher response and worker tick.
const current = { Catalog, feedApp, LocalQwen };
const owner = "local",
  host = "home.example.ts.net",
  hour = 3600000;
let previous: typeof current, directory: string, now: number, count: number;
let home: ReturnType<typeof machine>,
  laptop: ReturnType<typeof machine> | undefined;
let offline: boolean,
  blockSecondPage: boolean,
  revisedTitle: boolean,
  outage: boolean;

let finishPoll: (() => Promise<unknown>) | undefined;
function issues() {
  return rss(
    Array.from(
      { length: count },
      (_, i) =>
        `<item><guid>issue-${i}</guid><title>Inlet ${i}${revisedTitle ? " updated" : ""}</title><link>/issue-${i}</link>
    <pubDate>Tue, 01 Jan 2019 12:00:00 GMT</pubDate>
    <description><![CDATA[<p>${source.join("</p><p>")}</p><p>Station ${i}</p>]]></description></item>`,
    ).join(""),
  );
}

function machine(role: "home" | "laptop", build = current) {
  const path = join(directory, role);
  mkdirSync(path, { recursive: true });
  const db = new build.Catalog(join(path, "feeds.sqlite"));
  const mock = localFixture();
  const { app, poller, replica } = build.feedApp(db, {
    hybrid: { role, host, owner },
    ...(role === "home" && { tailnet: { host, login: "reader@example.org" } }),
    peerTransport: async (message) => {
      if (
        offline ||
        (blockSecondPage &&
          message.action === "exchange" &&
          message.op.action === "pull" &&
          message.op.topic === "article" &&
          message.op.cursor > 0)
      )
        throw Error("Disconnected");
      if (
        finishPoll &&
        message.action === "exchange" &&
        message.op.action === "head"
      ) {
        const poll = finishPoll;
        finishPoll = undefined;
        await poll();
      }
      return home.replica.serve(message);
    },
    now: () => now,
    jitter: () => 0,
    localQwen: { transport: mock.transport },
    download: async (url) => ({
      url,
      aliases: [url],
      status: outage ? 503 : 200,
      headers: new Headers({ "content-type": "application/rss+xml" }),
      bytes: Buffer.from(issues()),
    }),
  });
  const ai = new build.LocalQwen(db, mock.transport);
  return { db, mock, ai, poller, replica: replica!, close: () => app.close() };
}

test.beforeAll(async () => {
  const parent = resolve("playwright-report");
  mkdirSync(parent, { recursive: true });
  const release = mkdtempSync(join(parent, "pr18-"));
  try {
    extractRelease("hybrid", release, ["service", "shared"]);
    const load = (name: string) =>
      import(pathToFileURL(join(release, "service", name + ".ts")).href);
    previous = {
      Catalog: (await load("catalog")).Catalog,
      feedApp: (await load("app")).feedApp,
      LocalQwen: (await load("local-qwen")).LocalQwen,
    };
  } finally {
    rmSync(release, { recursive: true, force: true });
  }
});
test.beforeEach(() => {
  // The real report rejects service data under the application tree,
  // including Playwright's default test-results directory.
  directory = mkdtempSync(join(tmpdir(), "reading-box-pr18-"));
  blockSecondPage = false;
  finishPoll = undefined;
  revisedTitle = false;
  outage = false;
  now = Date.UTC(2026, 11, 10, 11);
  count = 1;
  offline = false;
  laptop = undefined;
  home = machine("home", previous);
});
test.afterEach(async () => {
  await laptop?.close();
  await home.close();
  rmSync(directory, { recursive: true, force: true });
});

for (const delay of [0.5, 2]) {
  test(`PR18 upgrade keeps a reactivation historical after a ${delay} hour delay`, async () => {
    const { subscription } = await home.poller.subscribe(owner, example);
    home.ai.configure(owner, true, 0, qwenEngine);
    home.db.unsubscribe(owner, subscription.id);
    now += 12 * hour;
    count = 101;
    await home.poller.subscribe(owner, example);
    now += delay * hour;
    await home.poller.refresh(owner, subscription.id);
    await home.close();

    const path = join(directory, "home");
    const hash = () =>
      createHash("sha256")
        .update(readFileSync(join(path, "feeds.sqlite")))
        .digest("hex");
    const before = hash();
    const report = JSON.parse(
      execFileSync(process.execPath, ["service/essence-report.ts"], {
        env: {
          ...process.env,
          READING_BOX_DATA_DIR: path,
          READING_BOX_PROFILE: owner,
        },
        encoding: "utf8",
      }),
    );
    expect(hash()).toBe(before);
    expect(report.status).toMatchObject({
      total: 101,
      eligible: 101,
      queued: 0,
      options: { history: false },
    });
    home = machine("home");
    const inventory = await essenceInventory(home.db.db, owner, now);
    expect(inventory.status.queued).toBe(report.status.queued);
    expect(inventory.arrivals.excludedInitial).toBe(101);
    await new EssenceQueue(home.db, home.ai, () => now).tick();
    expect(home.mock.calls).toEqual([]);
    count++;
    now += hour;
    await home.poller.refresh(owner, subscription.id);
    await home.close();
    home = machine("home");
    await checkOnlyNewStory(101);
  });
}

async function checkOnlyNewStory(index: number) {
  now += 180000;
  const queue = new EssenceQueue(home.db, home.ai, () => now);
  const inventory = await essenceInventory(home.db.db, owner, now);
  expect(inventory.status).toMatchObject({
    total: index + 1,
    eligible: index + 1,
    queued: 1,
    options: { history: false },
  });
  expect(inventory.arrivals.excludedInitial).toBe(index);
  await queue.tick();
  await queue.tick();
  expect(home.mock.calls).toEqual(["essence", "review"]);
  const articles = home.db.articles(owner, 200).items;
  expect(
    queue
      .previews(
        owner,
        articles.map((a) => a.id),
      )
      .map((p) => p.id),
  ).toEqual([
    articles.find(
      (a) => a.title === "Inlet " + index + (revisedTitle ? " updated" : ""),
    )!.id,
  ]);
}

async function sync() {
  await laptop!.replica.sync();
  expect(laptop!.replica.status().issue).toBeUndefined();
  expect(laptop!.replica.pending()).toBe(0);
}
async function upgradePair() {
  await laptop!.close();
  await home.close();
  home = machine("home");
  laptop = machine("laptop");
}

for (const initial of [0, 2, 43]) {
  test(`PR18 upgrade prepares only one new laptop delivery after ${initial} original stories`, async () => {
    home.ai.configure(owner, true, 0, qwenEngine);
    count = initial;
    const { subscription } = await home.poller.subscribe(owner, example);
    laptop = machine("laptop", previous);
    await laptop.replica.link.join(home.replica.link.offer().code);
    blockSecondPage = initial > 40;
    if (blockSecondPage) {
      await laptop.replica.sync();
      expect(laptop.replica.status().issue).toBeTruthy();
    } else await sync();
    const feed = laptop.db.find(owner, example)!;
    expect(feed.last_success).toBeNull();
    expect(laptop.db.articles(owner, 100).items).toHaveLength(
      Math.min(initial, 40),
    );
    await upgradePair();
    if (blockSecondPage) {
      // Even a positive home confirmation cannot commit an unfinished pull.
      await laptop.replica.sync();
      expect(laptop.replica.status().issue).toBeTruthy();
      expect(laptop.db.arrivals.pendingPoll(feed.id)).toBe(true);
      await upgradePair();
      blockSecondPage = false;
    }
    await sync();
    expect(laptop.db.articles(owner, 100).items).toHaveLength(initial);
    expect(laptop.db.arrivals.pendingPoll(feed.id)).toBe(false);
    now += hour;
    count++;
    offline = true;
    expect((await laptop.replica.refresh(feed.id)).status).toBe("updated");
    offline = false;
    await sync();
    await sync();
    now += hour;
    await home.poller.refresh(owner, subscription.id);
    await checkOnlyNewStory(initial);
    await sync();
    await sync();
    expect(laptop.mock.calls).toEqual([]);
    expect(
      (await essenceInventory(laptop.db.db, owner, now)).status,
    ).toMatchObject({ accepted: 1, queued: 0, role: "laptop" });
  });
}
for (const prior of [
  "old stories",
  "earlier laptop poll",
  "older home gap",
  "interrupted restart",
  "laptop activation",
  "failed laptop reactivation",
]) {
  test(`a PR18 transfer with ${prior} cannot end a pending reactivation`, async () => {
    home.ai.configure(owner, true, 0, qwenEngine);
    const { subscription } = await home.poller.subscribe(owner, example);
    laptop = machine("laptop", previous);
    await laptop.replica.link.join(home.replica.link.offer().code);
    await sync();
    if (
      prior === "earlier laptop poll" ||
      prior === "failed laptop reactivation"
    ) {
      now += hour;
      offline = true;
      await laptop.replica.refresh(laptop.db.find(owner, example)!.id);
      offline = false;
      await sync();
    } else if (prior === "older home gap" || prior === "interrupted restart") {
      now += 2 * hour;
      await home.poller.refresh(owner, subscription.id);
      await sync();
    }
    const collector =
      prior === "laptop activation" || prior === "failed laptop reactivation"
        ? laptop
        : home;
    const originalId = collector.db.find(owner, example)!.id;
    collector.db.unsubscribe(owner, originalId);
    await sync();
    if (prior === "failed laptop reactivation") {
      now += hour;
      outage = true;
      expect((await collector.poller.subscribe(owner, example)).status).toBe(
        "failed",
      );
      outage = false;
    } else if (prior === "interrupted restart") {
      now += hour;
      home.db.acceptKnown(owner, originalId, now);
      expect(home.db.claim(owner, originalId, now, true)).toBeTruthy();
    } else {
      expect((await collector.poller.subscribe(owner, example)).status).toBe(
        "cooldown",
      );
    }
    await sync();
    const { id } = laptop.db.find(owner, example)!;
    await upgradePair();
    await sync();
    expect(laptop.db.arrivals.pendingPoll(id)).toBe(true);
    now += hour;
    count = 5;
    offline = true;
    await laptop.replica.refresh(id);
    offline = false;
    await sync();
    now += hour;
    await home.poller.refresh(owner, subscription.id);
    const inventory = await essenceInventory(home.db.db, owner, now);
    expect(inventory.arrivals.excludedInitial).toBe(5);
    expect(inventory.status.queued).toBe(0);
    count++;
    now += hour;
    await home.poller.refresh(owner, subscription.id);
    await checkOnlyNewStory(5);
  });
}

test("home recognises a completed PR18 subscription collected on the laptop", async () => {
  home.ai.configure(owner, true, 0, qwenEngine);
  laptop = machine("laptop", previous);
  await laptop.poller.subscribe(owner, example);
  await laptop.replica.link.join(home.replica.link.offer().code);
  await sync();
  const { id, last_success } = home.db.find(owner, example)!;
  expect(last_success).toBeNull();
  await upgradePair();
  await sync();
  now += hour;
  count++;
  await home.poller.refresh(owner, id);
  await checkOnlyNewStory(1);
});

for (const variant of ["unchanged", "reactivated", "new title", "withdrawn"]) {
  test(`first offline PR18 laptop delivery requires unchanged home evidence across restart (${variant})`, async () => {
    home.ai.configure(owner, true, 0, qwenEngine);
    const { subscription } = await home.poller.subscribe(owner, example);
    laptop = machine("laptop", previous);
    await laptop.replica.link.join(home.replica.link.offer().code);
    await sync();
    const { id } = laptop.db.find(owner, example)!;
    await upgradePair();
    offline = true;
    now += hour;
    if (variant === "reactivated") {
      home.db.unsubscribe(owner, subscription.id);
      // Even successful reactivation changed the boundary at home.
      await home.poller.subscribe(owner, example);
    }
    count++;
    expect((await laptop.replica.refresh(id)).status).toBe("updated");
    expect(
      (await essenceInventory(laptop.db.db, owner, now)).status.queued,
    ).toBe(0);
    if (variant === "withdrawn") laptop.db.withdrawPeer(id, "issue-1");
    if (variant === "new title") {
      now += hour;
      revisedTitle = true;
      await laptop.replica.refresh(id);
    }
    await upgradePair();
    offline = false;
    await sync();
    await sync();
    if (variant === "unchanged" || variant === "new title")
      await checkOnlyNewStory(1);
    else {
      const report = await essenceInventory(home.db.db, owner, now);
      expect(report.status).toMatchObject({
        total: 2,
        eligible: variant === "withdrawn" ? 1 : 2,
        queued: 0,
      });
      await new EssenceQueue(home.db, home.ai, () => now).tick();
      expect(home.mock.calls).toEqual([]);
    }
  });
}

test("an independent poll finishing during the first handshake waits for confirmation before upload", async () => {
  home.ai.configure(owner, true, 0, qwenEngine);
  await home.poller.subscribe(owner, example);
  laptop = machine("laptop", previous);
  await laptop.replica.link.join(home.replica.link.offer().code);
  await sync();
  const { id } = laptop.db.find(owner, example)!;
  await upgradePair();
  now += hour;
  count++;
  finishPoll = () => laptop!.poller.refresh(owner, id);
  await laptop.replica.sync();
  expect(laptop.replica.pending()).toBeGreaterThan(0);
  expect(home.db.articles(owner, 10).items).toHaveLength(1);
  await sync();
  await checkOnlyNewStory(1);
});
