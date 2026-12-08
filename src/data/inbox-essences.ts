import { useEffect } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import type { BrowserSession } from "./connection";
import type { Library } from "./store";
import type { Row } from "./search";
import type { StageSummary } from "../../shared/summary";
import { displayableSummary } from "../../shared/edition";
import type { Coverage } from "../../shared/summary";

export const depthKey = (id: string, depth: string) =>
  JSON.stringify(["last-summary", id, depth]);

// Only fetch completed summaries for the displayed result page. A slow service
// never holds up the metadata query, first paint, keyboard navigation or Back.
export function useInboxEssences(
  library: Library,
  session: BrowserSession | undefined,
  rows: Row[],
  offline: boolean,
) {
  const page = JSON.stringify(
    rows.flatMap(({ a }) =>
      a.summarySource && a.summaryRevision && a.editionCoverage
        ? [[a.id, a.summarySource, a.summaryRevision, a.editionCoverage]]
        : [],
    ),
  );
  const cached = useLiveQuery(async () => {
    const refs = JSON.parse(page) as string[][];
    const entries = await library.summaries.bulkGet(
      refs.map(([id]) => depthKey(id, "essence")),
    );
    return new Map(
      entries.flatMap((entry, i) =>
        displayableSummary(
          entry?.summary,
          refs[i][2],
          refs[i][3] as Coverage,
          "essence",
        )
          ? [[refs[i][0], entry.summary] as const]
          : [],
      ),
    );
  }, [library, page]);
  useEffect(() => {
    if (!session || offline || page === "[]") return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        if (document.visibilityState !== "visible") return;
        const refs = JSON.parse(page) as string[][];
        for (let i = 0; active && i < refs.length; i += 64) {
          const batch = refs.slice(i, i + 64);
          const values = await session!.request<
            { id: string; summary: StageSummary }[]
          >("inbox-essences", "POST", { ids: batch.map((r) => r[1]) });
          if (!active) return;
          await library.transaction(
            "rw",
            library.articleList,
            library.summaries,
            async () => {
              for (const { id, summary } of values) {
                const ref = batch.find((r) => r[1] === id);
                if (
                  !ref ||
                  !displayableSummary(
                    summary,
                    ref[2],
                    ref[3] as Coverage,
                    "essence",
                  )
                )
                  continue;
                const key = depthKey(ref[0], "essence");
                const old = (await library.summaries.get(key))?.summary;
                if (
                  displayableSummary(
                    old,
                    ref[2],
                    ref[3] as Coverage,
                    "essence",
                  ) &&
                  old.engine === summary.engine
                )
                  continue;
                const current = await library.articleList.get(ref[0]);
                if (
                  current?.summaryRevision === summary.revision &&
                  current.editionCoverage === summary.coverage &&
                  current.summarySource === id
                )
                  await library.summaries.put({
                    key,
                    articleId: ref[0],
                    summary,
                    paragraphs: summary.paragraphs,
                  });
              }
            },
          );
        }
      } catch {
        /* A disconnected service leaves already delivered previews usable. */
      } finally {
        if (active) timer = setTimeout(refresh, 4000);
      }
    }
    timer = setTimeout(refresh, 180);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [library, session, page, offline]);
  return cached;
}

declare const __DEMO_ESSENCES__: Record<
  string,
  { revision: string; text: string }
>;
export function useDemoEssences(library: Library, enabled: boolean) {
  return useLiveQuery(async () => {
    if (!enabled) return;
    const articles = await library.articles.bulkGet(
      Object.keys(__DEMO_ESSENCES__),
    );
    return new Map(
      articles.flatMap((a) => {
        if (
          !a ||
          !a.permissions.summarise ||
          !a.permissions.display ||
          a.coverage === "missing"
        )
          return [];
        const sample = __DEMO_ESSENCES__[a.id];
        return sample?.revision === a.bodyHash
          ? [
              [
                a.id,
                { coverage: a.coverage, paragraphs: [sample.text] },
              ] as const,
            ]
          : [];
      }),
    );
  }, [library, enabled]);
}
