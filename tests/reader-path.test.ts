import { describe, expect, it } from "vitest";
import {
  defaultDepths,
  fullDepths,
  setDepth,
} from "../shared/reading-preferences";
import { summaryDepths } from "../shared/summary";
import { readerPath, readingRoute } from "../src/data/reader-path";
import type { Article } from "../src/data/model";

function article(text: string): Article {
  return {
    id: "harbour",
    source: "rss",
    sourceKey: "dispatch",
    library: "subscriptions",
    title: "At the lock",
    publication: "Field Record",
    received: "2026-10-18",
    bodyHash: "edition-one",
    coverage: "excerpt",
    permissions: { display: true, retain: true, summarise: true, copy: true },
    blocks: [{ kind: "paragraph", text }],
  };
}

describe("paired reading destinations", () => {
  it.each([
    "Read more",
    "Why did the sea wall fail?",
    "The harbour reopened, although…",
    "The team collected samples. See the missing table.",
  ])("opens only the permitted source for %s", (text) => {
    const path = readerPath(article(text), true, false);
    expect(path.supported).toEqual([]);
    expect(path.limitation).not.toMatch(/short|article length/i);
    for (const d of summaryDepths)
      for (const intent of [undefined, "detail", "cached"] as const)
        expect(readingRoute(path, fullDepths, d, intent)).toEqual({
          stage: "original",
        });
  });

  it("keeps recommendations separate from evidence and from settings", () => {
    const short = readerPath(
      article("The harbour opens on Friday."),
      true,
      false,
    );
    expect(short.supported).toEqual(["essence"]);
    expect(readingRoute(short, defaultDepths, "brief")).toEqual({
      stage: "essence",
    });
    expect(readingRoute(short, fullDepths, "understanding")).toEqual({
      stage: "essence",
      intent: "cached",
    });
    expect(readingRoute(short, fullDepths, "brief", "detail")).toEqual({
      stage: "essence",
      intent: "cached",
    });
    expect(
      readingRoute(short, defaultDepths, "brief", "cached", ["brief"]),
    ).toEqual({ stage: "brief", intent: "cached" });
    const extra = readerPath(
      article("The lock opens on Friday. Two boats will depart at noon."),
      true,
      false,
    );
    expect(extra.recommended).toEqual(["essence"]);
    expect(extra.supported).toEqual(["essence", "brief"]);
    expect(readingRoute(extra, defaultDepths, "brief", "detail")).toEqual({
      stage: "brief",
      intent: "detail",
    });
    const hidden = setDepth(defaultDepths, "brief", false);
    expect(readingRoute(extra, hidden, "brief", "cached", ["brief"])).toEqual({
      stage: "essence",
      intent: "cached",
    });
  });

  it("offers a developed excerpt at every permitted depth and respects later restrictions", () => {
    const a = article(
      "The team recorded lower levels. Water fell because the sluice opened. However, the gauge may be unreliable.",
    );
    const path = readerPath(a, true, false);
    expect(path.recommended).toEqual(summaryDepths);
    expect(
      readingRoute(
        path,
        setDepth(fullDepths, "brief", false),
        "understanding",
        "detail",
      ),
    ).toEqual({ stage: "understanding", intent: "detail" });
    for (const changed of [
      { ...a, withdrawn: true },
      { ...a, permissions: { ...a.permissions, display: false } },
      { ...a, permissions: { ...a.permissions, retain: false } },
      { ...a, permissions: { ...a.permissions, summarise: false } },
    ]) {
      const restricted = readerPath(changed, true, false);
      expect(restricted.supported).toEqual([]);
      expect(readingRoute(restricted, fullDepths, "essence")).toEqual({
        stage: "original",
      });
    }
  });
});
