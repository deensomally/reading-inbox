import "fake-indexeddb/auto";
import { expect, it, beforeEach, afterEach } from "vitest";
import { Catalog } from "../service/catalog.ts";
import { ReadingSync } from "../service/reading-sync.ts";
import {
  mergeReading,
  type ReadingBatch,
  type ReadingEdit,
} from "../shared/reading-sync.ts";
import { adaptDelivery, LiveLibrary } from "../src/data/live-library";
import { syncReadings, pendingPrefix } from "../src/data/reading-sync";
import { archiveBatch, undoArchive } from "../src/data/archive";
import { parseFeed } from "../service/parser.ts";
import { example, rss, item } from "./feeds/publisher.ts";

let db: Catalog,
  service: ReadingSync,
  pc: LiveLibrary,
  laptop: LiveLibrary,
  id: string,
  revision: string;
const client = {
  async request<T>(path: string, method?: string, body?: unknown): Promise<T> {
    expect([path, method]).toEqual(["reading", "POST"]);
    const batch = JSON.parse(JSON.stringify(body)) as ReadingBatch;
    expect(JSON.stringify(batch)).not.toContain("Field reports");
    return service.exchange("local", batch) as T;
  },
};
function seed(count: number) {
  const parsed = parseFeed(
    rss(
      Array.from({ length: count }, (_, i) =>
        item("news" + i, "/news" + i, "Report " + i),
      ).join(""),
    ),
    example,
  );
  db.subscribe(
    "local",
    {
      url: example,
      aliases: [example],
      parsed,
      noStore: false,
      etag: null,
      modified: null,
      freshness: null,
    },
    Date.now(),
    0,
  );
  return db
    .articles("local", 100)
    .items.map((a) => adaptDelivery(db.article("local", a.id)));
}
const sync = (lib: LiveLibrary) => syncReadings(lib, client);
beforeEach(async () => {
  db = new Catalog(":memory:");
  service = new ReadingSync(db);
  pc = new LiveLibrary(crypto.randomUUID());
  laptop = new LiveLibrary(crypto.randomUUID());
  const articles = seed(1);
  id = articles[0].id;
  revision = articles[0].bodyHash;
  await Promise.all([pc.deliver(articles), laptop.deliver(articles)]);
});
afterEach(async () => {
  db.close();
  await Promise.all([pc.delete(), laptop.delete()]);
});

it("seeds the PR16 profile once, withholds blank defaults and transfers legacy positions without moving local offsets", async () => {
  await pc.states.put({
    id,
    saved: true,
    archived: true,
    opened: true,
    deepest: "original",
    lastStage: "brief",
  });
  await pc.positions.put({ id: id + "/original", top: 413 });
  await sync(laptop);
  await sync(pc);
  await sync(laptop);
  expect(await laptop.states.get(id)).toMatchObject({
    saved: true,
    archived: true,
    opened: true,
    deepest: "original",
    lastStage: "brief",
  });
  expect((await laptop.positions.get(id + "/original"))?.remote).toMatchObject({
    top: 413,
    revision,
  });
  await laptop.rememberPosition(id + "/original", 822, revision, 0.52);
  await laptop.changeFlag(id, "saved");
  await sync(laptop);
  await sync(pc);
  expect(await pc.positions.get(id + "/original")).toMatchObject({
    top: 413,
    remote: { top: 822, fraction: 0.52, revision },
  });
  expect(await pc.states.get(id)).toMatchObject({
    saved: false,
    archived: true,
  });
  await sync(pc);
  expect(
    service.exchange("local", { cursor: 0, updates: [] }).items,
  ).toHaveLength(4);
});
it("merges independent offline edits, keeps the deepest progress and shares archive Undo", async () => {
  await sync(pc);
  await sync(laptop);
  await pc.viewed(id, "original", true);
  await pc.markRead(id, "publisherOpened");
  await archiveBatch(pc, [id], "first");
  await laptop.changeFlag(id, "saved");
  await laptop.viewed(id, "brief", true);
  await sync(pc);
  await sync(laptop);
  await sync(pc);
  for (const lib of [pc, laptop])
    expect(await lib.states.get(id)).toMatchObject({
      saved: true,
      archived: true,
      opened: true,
      deepest: "original",
      publisherOpened: true,
    });
  expect(await undoArchive(pc, "first")).toBe(1);
  await sync(pc);
  await sync(laptop);
  expect(await laptop.states.get(id)).toMatchObject({
    archived: false,
    saved: true,
  });
  await archiveBatch(pc, [id], "second");
  await sync(pc);
  await sync(laptop);
  await laptop.changeFlag(id, "archived");
  await laptop.changeFlag(id, "archived");
  await sync(laptop);
  await sync(pc);
  expect(await undoArchive(pc, "second")).toBe(0);
});
it("retries lost responses idempotently and preserves an edit racing its acknowledgement", async () => {
  await pc.changeFlag(id, "saved");
  await expect(
    syncReadings(pc, {
      async request(path, method, body) {
        await client.request(path, method, body);
        throw Error("lost response");
      },
    }),
  ).rejects.toThrow("lost response");
  pc.close();
  await pc.open();
  const first = service.exchange("local", { cursor: 0, updates: [] });
  await syncReadings(pc, {
    async request<T>(path: string, method?: string, body?: unknown) {
      const reply = await client.request<T>(path, method, body);
      await pc.changeFlag(id, "saved");
      return reply;
    },
  });
  expect(service.exchange("local", { cursor: 0, updates: [] })).toEqual(first);
  expect(await pc.meta.where("id").startsWith(pendingPrefix).count()).toBe(1);
  await sync(pc);
  await sync(laptop);
  expect((await laptop.states.get(id))?.saved).toBe(false);
  expect((await pc.states.get(id))?.saved).toBe(false);
});
it("holds the cursor until delivery, rejects foreign article IDs and resolves conflicting replays", async () => {
  await pc.changeFlag(id, "archived");
  await sync(pc);
  const a = (await laptop.articles.get(id))!;
  await laptop.states.delete(id);
  await laptop.articles.delete(id);
  await sync(laptop);
  expect((await laptop.meta.get("reading/cursor"))?.value).toBe(0);
  await laptop.deliver([a]);
  await sync(laptop);
  expect((await laptop.states.get(id))?.archived).toBe(true);
  const updates = service.exchange("local", { cursor: 0, updates: [] }).items;
  expect(service.exchange("other", { cursor: 0, updates })).toEqual({
    items: [],
    cursor: 0,
    more: false,
  });
  const old: ReadingEdit = {
      field: "saved",
      value: true,
      at: 20,
      op: "a",
      clock: 1,
    },
    concurrent = { ...old, value: false, op: "b" };
  expect(mergeReading(old, concurrent)).toEqual(mergeReading(concurrent, old));
  expect(mergeReading(old, { ...concurrent, at: 1, clock: 2 })).toMatchObject({
    value: false,
  });
});
it("paginates the first sync and persists updates across a failed archive transaction", async () => {
  db.close();
  db = new Catalog(":memory:");
  service = new ReadingSync(db);
  const many = seed(67);
  await pc.deliver(many);
  const ids = await pc.states.toCollection().primaryKeys();
  await laptop.deliver(many);
  await expect(
    pc.transaction(
      "rw",
      [pc.states, pc.meta, pc.archiveUndo, pc.articleList],
      async () => {
        await archiveBatch(pc, ids, "discard");
        throw Error("abort");
      },
    ),
  ).rejects.toThrow("abort");
  expect(await pc.meta.where("id").startsWith(pendingPrefix).count()).toBe(0);
  await archiveBatch(pc, ids, "archive");
  await sync(pc);
  await sync(laptop);
  expect(
    (await laptop.states.toArray()).filter((s) => s.archived),
  ).toHaveLength(67);
  expect(await pc.meta.where("id").startsWith(pendingPrefix).count()).toBe(0);
});
