import "fake-indexeddb/auto";
import { expect, it, vi } from "vitest";
import { Catalog } from "../service/catalog.ts";
import { feedApp } from "../service/app.ts";
import { parseFeed } from "../service/parser.ts";
import { batchSize } from "../shared/reading-sync.ts";
import {
  BrowserSession,
  connections,
  pairBrowser,
} from "../src/data/connection";
import { waitingPrefix, pendingPrefix } from "../src/data/reading-sync";
import { parseBackup } from "../src/data/backup-format";
import { adaptDelivery, collect, LiveLibrary } from "../src/data/live-library";
import { exportLibrary, restoreLibrary } from "../src/data/portable-library";
import { example, rss, item } from "./feeds/publisher.ts";

it("syncs restored Saved flags when a rebuilt collector rediscovers their UUIDs without blocking a later Archive edit", async () => {
  const old = new Catalog(":memory:"),
    rebuilt = new Catalog(":memory:");
  const source = new LiveLibrary(crypto.randomUUID()),
    restored = new LiveLibrary(crypto.randomUUID()),
    peer = new LiveLibrary(crypto.randomUUID());
  const entry = (title: string) => item(title, "/" + title, title);
  const all = rss(
    Array.from({ length: batchSize + 1 }, (_, i) => entry("report" + i)).join(
      "",
    ),
  );
  let feed = all,
    now = Date.now();
  const { app, poller } = feedApp(rebuilt, {
    readerPort: 5173,
    localQwen: {},
    tailnet: { host: "desk.private.ts.net", login: "reader@example.org" },
    now: () => now,
    download: async (url) => ({
      url,
      aliases: [url],
      status: 200,
      headers: new Headers({ "content-type": "application/rss+xml" }),
      bytes: Buffer.from(feed),
    }),
  });
  // Exercise the paired reader and normal delivery protocol entirely in memory.
  const location = new URL("http://localhost:5173");
  vi.stubGlobal("location", location);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const res = await app.inject({
      url,
      method: init.method as "GET" | "POST",
      headers: {
        ...Object.fromEntries(new Headers(init.headers)),
        host: location.host,
        origin: location.origin,
        "sec-fetch-site": "same-origin",
      },
      payload: init.body as string | undefined,
    });
    return new Response(res.body, {
      status: res.statusCode,
      headers: { "content-type": "application/json" },
    });
  });
  const pair = async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/browser/codes",
      headers: { authorization: "Bearer " + rebuilt.credential("local") },
    });
    return new BrowserSession(await pairBrowser(res.json().code));
  };
  try {
    old.subscribe(
      "local",
      {
        url: example,
        aliases: [example],
        parsed: parseFeed(all, example),
        noStore: false,
        etag: null,
        modified: null,
        freshness: null,
      },
      now,
      0,
    );
    await source.deliver(
      old
        .articles("local", 100)
        .items.map((a) => adaptDelivery(old.article("local", a.id))),
    );
    // Use IndexedDB's actual key order. The first batch has no match yet.
    const articles = await source.articles.toArray();
    expect(articles).toHaveLength(batchSize + 1);
    const last = articles.pop()!;
    for (const a of articles) await source.changeFlag(a.id, "saved");
    const backup = parseBackup(
      JSON.stringify(await exportLibrary(source, "subscriptions")),
      "subscriptions",
    );
    const first = await pair(),
      second = await pair();
    await collect(restored, first);
    const preview = await restoreLibrary(restored, backup, true);
    expect(preview.rows.every((row) => row.added)).toBe(true);
    await restoreLibrary(restored, backup, true, preview);
    await restored.changeFlag(last.id, "archived");
    feed = rss(entry(last.title));
    const { subscription } = await poller.subscribe("local", example);
    await collect(restored, first);
    await collect(peer, second);
    expect(await peer.states.toArray()).toMatchObject([{ archived: true }]);
    expect(
      rebuilt.db
        .prepare("SELECT count(*) n FROM reading_fields WHERE field='saved'")
        .get()!.n,
    ).toBe(0);

    expect(
      await restored.meta.where("id").startsWith(waitingPrefix).count(),
    ).toBe(batchSize);
    expect(
      await restored.meta.where("id").startsWith(pendingPrefix).count(),
    ).toBe(0);
    restored.close();
    await restored.open();
    now += 3600000;
    feed = all;
    await poller.refresh("local", subscription.id);
    await collect(restored, first);
    const mapped = await restored.articles.get(articles[0].id);
    expect(mapped?.sourceKey).not.toBe(articles[0].sourceKey);
    expect(await restored.articles.count()).toBe(batchSize + 1);
    expect(
      await restored.meta.where("id").startsWith(waitingPrefix).count(),
    ).toBe(0);
    expect(
      await restored.meta.where("id").startsWith(pendingPrefix).count(),
    ).toBe(0);
    await collect(peer, second);
    expect((await peer.states.get("rss-" + mapped!.sourceKey))?.saved).toBe(
      true,
    );
    await collect(restored, first);
    await collect(peer, second);
    expect((await peer.states.toArray()).filter((s) => s.saved)).toHaveLength(
      batchSize,
    );
    expect(
      (await peer.states.toArray()).filter((s) => s.archived),
    ).toHaveLength(1);
  } finally {
    vi.unstubAllGlobals();
    await app.close();
    old.close();
    await Promise.all([
      source.delete(),
      restored.delete(),
      peer.delete(),
      connections.delete(),
    ]);
  }
}, 30000);
