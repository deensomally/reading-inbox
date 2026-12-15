import "fake-indexeddb/auto";
import { expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { initialState, type ArticleListItem } from "../src/data/model.ts";
import { nextWindow, type ReadingView } from "../src/data/reading-window.ts";
import {
  buildCatalog,
  defaults,
  orderedRows,
  resultPage,
} from "../src/data/search.ts";
import { LiveLibrary } from "../src/data/live-library.ts";

function view(): ReadingView {
  const articles: ArticleListItem[] = Array.from({ length: 10000 }, (_, i) => ({
    id: "a" + i,
    library: "subscriptions",
    title: "Dispatch " + i,
    publication: i % 2 ? "Lake" : "Hill",
    received: "2026-12-04",
    topics: i % 3 ? ["Tide"] : [],
    newestFirst: i,
    summarySource: "source-" + i,
    summaryRevision: "r" + i,
    editionCoverage: "complete",
  }));
  const catalog = buildCatalog(
    articles,
    articles.map((a) => initialState(a.id)),
  );
  return {
    catalog,
    ordered: orderedRows(catalog, "newest", false),
    collection: "Inbox",
    options: { ...defaults },
    terms: [],
  };
}
it("limits candidate disclosure, follows the current horizon in either direction and skips large jumps", () => {
  const v = view();
  const initial = nextWindow(v, "a0", 1)!;
  expect(initial.editions).toHaveLength(240);
  expect(initial.editions[0]).toEqual({ id: "source-0", revision: "r0" });
  const prior = { ids: initial.local.slice(0, 50), until: 123 };
  expect(nextWindow(v, "a32", 1, prior)).toBeUndefined();
  expect(nextWindow(v, "a42", 1, prior)).toMatchObject({ extend: true });
  expect(nextWindow(v, "a42", 1, prior)?.local[0]).toBe("a50");
  const jump = nextWindow(v, "a9000", 1, prior)!;
  expect(jump.local[0]).toBe("a9000");
  expect(jump).toMatchObject({ replace: true, extend: true });
  const reversed = nextWindow(v, "a4000", -1, {
    ids: jump.local.slice(0, 25),
    until: 123,
  })!;
  expect(reversed.local.slice(0, 3)).toEqual(["a4000", "a3999", "a3998"]);
  expect(reversed).toMatchObject({ replace: true, extend: true });
  const far = { ids: initial.local.slice(100, 150), until: 123 };
  expect(nextWindow(v, "a110", -1, far)?.local.slice(0, 3)).toEqual([
    "a99",
    "a98",
    "a97",
  ]);
  expect(nextWindow(v, "a125", -1, far)).toBeUndefined();
  expect(nextWindow(v, "a0", -1, prior)).toBeUndefined();
});
it("uses the full ordered search, filters and visible groups without sending query, title, user flags or text", () => {
  const v = view();
  v.options = {
    ...defaults,
    text: "private phrase",
    topic: "Tide",
    grouped: true,
    sort: "oldest",
  };
  v.terms = [
    new Set(["a7", "a9", "a10", "a11", "a13", "a17", "a997", "a998", "a9999"]),
  ];
  v.expanded = new Set(["Lake"]);
  v.ordered = orderedRows(v.catalog, "oldest", true);
  v.catalog.rows.get("a11")!.s.opened = true;
  v.catalog.rows.get("a13")!.a.summaryRevision = undefined;
  expect(nextWindow(v, "a997", 1)?.editions).toEqual([
    { id: "source-997", revision: "r997" },
    { id: "source-17", revision: "r17" },
    { id: "source-7", revision: "r7" },
  ]);
  v.expanded.clear();
  expect(nextWindow(v, "a997", 1)?.editions).toEqual([]);
});
it("combines the Essence filter with membership, does not surface archived articles by default, and handles empty matches", () => {
  const { catalog: c } = view();
  c.status.essence = new Set(["a4", "a7", "a4090"]);
  c.status.unarchived.delete("a7");
  c.status.archived.add("a7");
  const o = { ...defaults, essence: true };
  expect(resultPage(c, "Inbox", o, [], 40).rows.map((r) => r.a.id)).toEqual([
    "a4",
    "a4090",
  ]);
  expect(resultPage(c, "Archive", o, [], 40).rows[0].a.id).toBe("a7");
  expect(
    resultPage(c, "Inbox", { ...o, publication: "Lake" }, [new Set(["a4"])], 40)
      .total,
  ).toBe(0);
});
it("keeps gesture flags and progress independent and does not undo over a newer edit", async () => {
  const db = new LiveLibrary(randomUUID());
  try {
    await db.states.add({
      ...initialState("pending"),
      opened: true,
      deepest: "understanding",
    });
    const before = await db.setFlag("pending", "saved", true);
    expect(before).toBeGreaterThan(0);
    expect(await db.setFlag("pending", "saved", true)).toBeUndefined();
    const archived = await db.setFlag("pending", "archived", true);
    await db.setFlag("pending", "saved", false);
    await db.setFlag("pending", "saved", true);
    expect(await db.setFlag("pending", "saved", false, before)).toBeUndefined();
    expect(
      await db.setFlag("pending", "archived", false, archived),
    ).toBeGreaterThan(0);
    expect(await db.states.get("pending")).toMatchObject({
      saved: true,
      archived: false,
      opened: true,
      deepest: "understanding",
    });
  } finally {
    await db.delete();
  }
});
