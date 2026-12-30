import { it, expect } from "vitest";
import { buildCatalog, type SearchCatalog } from "../src/data/search.ts";
import {
  feedSnapshot,
  pendingFeed,
  updateLabel,
} from "../src/data/feed-updates.ts";
import { qwenEssenceEngine } from "../shared/summary.ts";
function catalog(ids: string[], lines: string[]): SearchCatalog {
  const raw = buildCatalog(
    ids.map((id) => ({
      id,
      title: id,
      author: "Fictional writer",
      publication: "Port journal",
      received: "2026-01-01",
      library: "subscriptions" as const,
      newestFirst: 1,
      topics: [],
    })),
    [],
  );
  return {
    ...raw,
    acceptedEssences: new Map(
      lines.map((id) => [
        id,
        {
          depth: "essence",
          coverage: "complete",
          engine: qwenEssenceEngine,
          revision: "a",
          paragraphs: ["A fictional bulletin."],
          evidence: [[1]],
        },
      ]),
    ),
  };
}
it("stages unique rows across several deliveries and keeps revised warnings visible", () => {
  const before = catalog(["a", "b"], ["a"]);
  const baseline = feedSnapshot(before);
  const received = catalog(["a", "b", "c"], ["a", "b", "c"]);
  received.acceptedEssences!.get("a")!.advisory = true;
  const pending = pendingFeed(received, baseline);
  expect(updateLabel(pending.articles, pending.essences)).toBe(
    "1 new article · 1 new Essence",
  );
  expect([...pending.catalog.status.unarchived]).toEqual(["a", "b"]);
  expect([...pending.catalog.acceptedEssences!.keys()]).toEqual(["a"]);
  expect(received.acceptedEssences!.size).toBe(3);
  const applied = pendingFeed(received, feedSnapshot(received));
  expect(applied.catalog).toBe(received);
  expect(updateLabel(applied.articles, applied.essences)).toBe("");
  received.status.unarchived.delete("c");
  expect(pendingFeed(received, baseline).articles).toBe(0);
  received.acceptedEssences!.delete("b");
  expect(pendingFeed(received, baseline).essences).toBe(0);
});
it("counts the new edition once without reviving withdrawn readings", () => {
  const a = catalog(["a"], ["a"]);
  const first = feedSnapshot(a);
  a.acceptedEssences!.get("a")!.revision = "b";
  const next = pendingFeed(a, first);
  expect(next.essences).toBe(1);
  expect(next.catalog.acceptedEssences!.size).toBe(0);
  expect(updateLabel(2, 3)).toBe("2 new articles · 3 new Essences");
});

it("carries arrivals during reveal over to the next batch without counting the accompanying line twice", () => {
  const shown = feedSnapshot(catalog(["a", "b"], []));
  const tapped = catalog(["a", "b", "c"], ["a", "c"]);
  const first = pendingFeed(tapped, shown);
  const during = catalog(["a", "b", "c", "d"], ["a", "b", "c", "d"]);
  expect([...first.newRows]).toEqual(["c"]);
  expect([...first.newLines]).toEqual(["a"]);
  const next = pendingFeed(during, feedSnapshot(tapped));
  expect([...next.newRows]).toEqual(["d"]);
  expect([...next.newLines]).toEqual(["b"]);
  expect([...next.catalog.acceptedEssences!.keys()]).toEqual(["a", "c"]);
});
