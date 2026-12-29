import { it, expect } from "vitest";
import { Catalog } from "../service/catalog.ts";
import { Poller } from "../service/poller.ts";
import { LocalQwen } from "../service/local-qwen.ts";
import { EssenceQueue } from "../service/essence-queue.ts";
import { DescriptionInbox } from "../service/description-inbox.ts";
import { digest } from "../service/types.ts";
import { preparationDefaults } from "../shared/preparation.ts";
import { qwenEngine } from "../shared/summary.ts";
import { displayableSummary, displayableInbox } from "../shared/edition.ts";
import { rss, example } from "./feeds/publisher.ts";
import { localFixture } from "./ai/qwen-fixture.ts";

const line = "Wind could have affected the readings at the inlet.";
const owner = "local";
async function setup() {
  const db = new Catalog(":memory:");
  let now = Date.now();
  const spec = { robots: "", extra: "", text: line };
  const urls: string[] = [];
  const opts = {
    now: () => now,
    download: async (url: string) => {
      urls.push(url);
      const wire = rss(
        '<item><guid isPermaLink="false">synthetic</guid><link>/inlet</link><title>Inlet weather</title><description>' +
          spec.text +
          "</description>" +
          spec.extra +
          "</item>",
      );
      return {
        url,
        aliases: [url],
        status: 200,
        bytes: new TextEncoder().encode(wire),
        headers: new Headers({
          "content-type": "application/xml",
          "cache-control": "private, no-store, no-cache",
          "x-robots-tag": spec.robots,
        }),
      };
    },
  };
  await new Poller(db, opts).subscribe(owner, example);
  const row = db.db.prepare("SELECT id,revision FROM articles").get()!;
  const id = String(row.id);
  const scope: import("../service/description-inbox.ts").DescriptionScope = {
    feed: db.find(owner, example)!.id,
    items: [
      { id, revision: String(row.revision), source: digest("synthetic") },
    ],
  };
  const descriptions = new DescriptionInbox(db, owner, scope);
  const fixture = localFixture();
  fixture.data.point.via = [1];
  const ai = new LocalQwen(db, fixture.transport, descriptions);
  const queue = new EssenceQueue(db, ai, () => now);
  ai.configure(owner, true, 0, qwenEngine);
  queue.preparation!.configure(owner, {
    ...preparationDefaults,
    continuous: true,
  });
  await queue.tick();
  expect(fixture.calls).toEqual([]);
  const refresh = async () => {
    now += 3600000;
    const result = await new Poller(db, { ...opts, descriptions }).refresh(
      owner,
      scope.feed,
    );
    expect(result.status).not.toBe("failed");
    await queue.tick();
  };
  return {
    db,
    spec,
    fixture,
    refresh,
    urls,
    scope,
    preview: () => queue.previews(owner, [id])[0]?.summary,
    article: () => db.article(owner, id),
  };
}
it("keeps the input transient and exposes a labelled local inbox line only for the chosen delivery", async () => {
  const { db, spec, fixture, refresh, urls, preview, article } = await setup();
  try {
    await refresh();
    const a = article();
    expect(a.descriptionOnly).toBe(true);
    expect(a.paragraphs).toEqual([]);
    expect(a.permissions).toMatchObject({
      display: false,
      retain: false,
      summarise: false,
    });
    expect(fixture.calls).toEqual(["essence", "review", "review"]);
    const s = preview();
    expect(s).toMatchObject({
      descriptionOnly: true,
      paragraphs: [fixture.data.point.text],
      evidence: [],
    });
    expect(displayableSummary(s, a.revision, a.coverage, "essence")).toBe(
      false,
    );
    expect(displayableInbox(s, a.revision, a.coverage, true)).toBe(true);
    expect(displayableInbox(s, "new", a.coverage, true)).toBe(false);
    expect(displayableInbox(s, a.revision, a.coverage, false)).toBe(false);
    for (const table of ["articles", "essence_jobs", "ai_cache", "changes"])
      expect(
        JSON.stringify(db.db.prepare("SELECT * FROM " + table).all()),
      ).not.toContain(line);
    await refresh();
    expect(preview()).toEqual(s);
    expect(fixture.calls).toHaveLength(3);
    expect(urls).toEqual([example, example, example]);
    spec.robots = "nosnippet";
    await refresh();
    expect(preview()).toBeUndefined();
    expect(fixture.calls).toHaveLength(3);
  } finally {
    db.close();
  }
});
it("keeps a failed description review reason without retaining the source or asking again", async () => {
  const { db, fixture, refresh, preview, article } = await setup();
  try {
    fixture.data.review = { s1: "uncertain", overall: "supported" };
    await refresh();
    const cached = preview();
    expect(cached).toMatchObject({
      descriptionOnly: true,
      evidence: [],
      advisory: true,
      reviewIssues: ["claim-uncertain"],
    });
    expect(article().paragraphs).toEqual([]);
    expect(JSON.stringify(cached)).not.toContain(line);
    await refresh();
    expect(preview()).toEqual(cached);
    expect(fixture.calls).toEqual(["essence", "review"]);
  } finally {
    db.close();
  }
});
it.each([
  "noai",
  "noarchive",
  "unselected",
  "body",
  "wrong revision",
  "limited",
  "paywall",
])("keeps %s excluded", async (reason) => {
  const { db, spec, fixture, refresh, scope, preview } = await setup();
  try {
    if (reason === "unselected") scope.items = [];
    else if (reason === "wrong revision")
      scope.items[0].revision = "0".repeat(64);
    else if (reason === "body")
      spec.extra = "<content:encoded>Full body is excluded</content:encoded>";
    else if (reason === "limited")
      spec.text = "Do not store or copy this article.";
    else if (reason === "paywall")
      spec.text = "Subscribe to read the full article.";
    else spec.robots = reason;
    await refresh();
    expect(preview()).toBeUndefined();
    expect(fixture.calls).toEqual([]);
  } finally {
    db.close();
  }
});
it("does not apply the selection to edited text under the same link", async () => {
  const { db, fixture, spec, refresh, preview } = await setup();
  try {
    await refresh();
    expect(preview()).toBeDefined();
    spec.text = "An entirely new weather report for the inlet.";
    await refresh();
    expect(preview()).toBeUndefined();
    expect(fixture.calls).toEqual(["essence", "review", "review"]);
  } finally {
    db.close();
  }
});
it("never persists a verbatim model echo of the feed description", async () => {
  const { db, fixture, refresh, preview } = await setup();
  try {
    fixture.data.point.text = line;
    await refresh();
    expect(preview()).toBeUndefined();
    expect(db.db.prepare("SELECT * FROM ai_cache").all()).toEqual([]);
  } finally {
    db.close();
  }
});

it.each([
  "success",
  "failed",
  "edition",
  "expired",
  "job",
  "withdrawn",
  "absent",
])(
  "honours a single explicit rephrasing request only on its failed edition · %s",
  async (kind) => {
    const { db, spec, fixture, refresh, scope, preview, article } =
      await setup();
    try {
      const old = fixture.data.point.text;
      fixture.data.point.text = line;
      await refresh();
      expect(preview()).toBeUndefined();
      const count = fixture.calls.length;
      const { id, revision } = article();
      const seq = Number(
        db.db
          .prepare("SELECT change_seq FROM essence_jobs WHERE article_id=?")
          .get(id)!.change_seq,
      );
      if (kind !== "absent")
        scope.once = {
          id,
          revision: kind === "edition" ? "f".repeat(64) : revision,
          seq: kind === "job" ? seq + 1 : seq,
          issued: Date.now() - (kind === "expired" ? 3600001 : 0),
        };
      if (kind === "withdrawn") spec.robots = "noai";
      if (kind !== "failed") fixture.data.point.text = old;
      await refresh();
      if (kind === "success") {
        expect(preview()?.descriptionOnly).toBe(true);
        expect(fixture.calls.slice(count)).toEqual([
          "essence",
          "review",
          "review",
        ]);
      } else {
        expect(preview()).toBeUndefined();
        if (kind !== "failed") expect(fixture.calls.length).toBe(count);
      }
      const after = fixture.calls.length;
      if (kind === "failed") expect(after).toBeGreaterThan(count);
      await refresh();
      expect(fixture.calls.length).toEqual(after);
      if (kind === "success" || kind === "failed") {
        expect(
          db.db
            .prepare("SELECT attempts FROM essence_jobs WHERE article_id=?")
            .get(id)?.attempts,
        ).toEqual(2);
        expect(
          db.db
            .prepare(
              "SELECT count(*) n FROM continuous_failures WHERE article_id=? AND change_seq=?",
            )
            .get(id, seq)?.n,
        ).toBe(1);
      }
    } finally {
      db.close();
    }
  },
);
