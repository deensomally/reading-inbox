import "fake-indexeddb/auto";
import { expect, it } from "vitest";
import { type Article, articleListItem, initialState } from "../src/data/model";
import { buildCatalog, defaults, orderedRows } from "../src/data/search";
import { batchCandidates, prepareMatches } from "../src/data/manual-batch";
import {
  previousPassage,
  previousPassages,
} from "../src/data/previous-passages";
import { Library } from "../src/data/store";
import type { BatchCommand, BatchStatus } from "../shared/manual";
const opening =
  "For a century, the Lark ran through a brick tunnel under East Bracken. Two years ago the city opened the river to the sky again.";
const qualification = "However, the park has yet to face a severe storm.";
function article(id: string, ...texts: string[]): Article {
  return {
    id,
    library: "subscriptions",
    publication: "Common Ground",
    title: "Uncovering a river",
    author: "Tess Alder",
    publisher: "https://example.org/river",
    received: "2026-01-02",
    source: "rss",
    sourceKey: id,
    bodyHash: "edition-" + id,
    blocks: texts.map((text) => ({ kind: "paragraph", text })),
    coverage: "complete",
    permissions: { display: true, retain: true, copy: true, summarise: true },
  };
}

it("scans past hundreds of ineligible or already prepared editions with the frozen full filtered chronology", async () => {
  const rows = Array.from({ length: 600 }, (_, i) => ({
    ...articleListItem(article(String(i))),
    newestFirst: i,
    publication: i % 7 ? "A" : "B",
    topics: ["river"],
    wordCount: i,
  }));
  const states = rows.map((a, i) => ({
    ...initialState(a.id),
    saved: i % 11 !== 0,
    archived: i === 1,
    opened: i === 3,
  }));
  const catalog = buildCatalog(rows, states);
  catalog.status.essence.add("5");
  const options = {
    ...defaults,
    text: "river",
    publication: "A",
    topic: "river",
    saved: true,
    read: "unread" as const,
    essence: true,
    grouped: true,
    sort: "longest" as const,
  };
  const all = batchCandidates({
    options,
    catalog,
    terms: [new Set(rows.slice(2).map((a) => a.id))],
    ordered: orderedRows(catalog, "longest", true),
    collection: "Saved",
    expanded: new Set(),
  });
  expect(all.map((a) => a.id)).toEqual(
    rows
      .filter((_, i) => i >= 2 && i % 7 && i % 11 && i !== 3 && i !== 5)
      .map((a) => a.id),
  );
  const requests: BatchCommand[] = [];
  const empty: BatchStatus = {
    enabled: true,
    automaticPaused: true,
    remainingMs: 200,
  };
  const client = {
    request: async <T>(_path: string, _method?: string, data?: unknown) => {
      const op = data as BatchCommand;
      requests.push(op);
      return {
        ...empty,
        positions: requests.length === 2 ? [5, 8, 9, 12, 15, 17] : [],
      } as T;
    },
  };
  await prepareMatches(client, all, 5, null);
  expect(requests).toHaveLength(3);
  expect(requests[2]).toMatchObject({
    action: "start",
    previous: null,
    size: 5,
    editions: [245, 248, 249, 252, 255].map((i) => all[i]),
  });
  const saved = batchCandidates({
    options: { ...options, read: "any", text: "", sort: "oldest" },
    catalog,
    terms: [],
    ordered: orderedRows(catalog, "oldest", true),
    collection: "Archive",
  });
  expect(saved.map((x) => x.id)).toEqual(["1"]);
});
it("keeps the publisher's original punctuation, internal whitespace, attribution and adjacent qualification", () => {
  const text = opening.replace("the city", "the  city");
  const a = article(
    "a",
    "Photo by Tess Alder.",
    text,
    qualification,
    "Next post",
  );
  expect(previousPassage(a)).toEqual({
    id: "a",
    revision: "edition-a",
    author: "Tess Alder",
    publication: "Common Ground",
    title: a.title,
    text: text + "\n\n" + qualification,
    coverage: "complete",
  });
  expect(
    previousPassage(article("a", opening, "However, the test conditions…")),
  ).toBeUndefined();
  expect(
    previousPassage({
      ...a,
      document: {
        nodes: [
          {
            tag: "figure",
            children: [{ tag: "figcaption", children: [text] }],
          },
        ],
        limitations: [],
      },
    }),
  ).toBeUndefined();
});
it("excludes incomplete, promotional, restricted, withdrawn and context-dependent quotes", () => {
  for (const text of [
    "Photo: Northbound. ",
    "Image courtesy of The Archive. ",
    "Subscribe for premium access. ",
    "Figure: Evening. ",
    "The report begins “We found the river. ",
    "Photograph by Northbound. ",
    "Sign up for more. ",
    "Click here to start. ",
    "But a different interpretation is possible. ",
    "This was later corrected. ",
  ]) {
    expect(previousPassage(article("a", text + opening))).toBeUndefined();
  }
  expect(previousPassage(article("a", opening.slice(0, -1)))).toBeUndefined();
  const caution = "The authors caution that a longer study is needed.";
  expect(previousPassage(article("b", opening, caution))?.text).toBe(
    opening + "\n\n" + caution,
  );
  expect(
    previousPassage(article("b", opening, "The study did not examine…")),
  ).toBeUndefined();
  const a = article("a", opening);
  for (const change of [
    { withdrawn: true },
    { subscriberOnly: true },
    { permissions: { ...a.permissions, copy: false } },
    { permissions: { ...a.permissions, retain: false } },
    { permissions: { ...a.permissions, display: false } },
  ])
    expect(previousPassage({ ...a, ...change })).toBeUndefined();
});
it("requires an opened current source, prefers saved and excludes old snapshots without changing reading state", async () => {
  const db = new Library("quotes-" + crypto.randomUUID(), true);
  try {
    const articles = ["old", "unopened", "read", "saved"].map((id) =>
      article(id, id.toUpperCase() + ". " + opening),
    );
    await db.deliver(articles);
    await db.states.bulkPut(
      articles.map(({ id }) => ({
        ...initialState(id),
        opened: id !== "unopened",
        saved: id === "saved" || id === "unopened",
      })),
    );
    await db.articleList.update("old", { passageRevision: "changed" });
    const before = await db.states.toArray();
    expect((await previousPassages(db)).map((q) => q.id)).toEqual([
      "saved",
      "read",
    ]);
    await db.articles.put({ ...articles[2], withdrawn: true });
    expect((await previousPassages(db)).map((q) => q.id)).toEqual(["saved"]);
    expect(await db.states.toArray()).toEqual(before);
    expect(await db.summaries.count()).toBe(0);
  } finally {
    await db.delete();
  }
});
