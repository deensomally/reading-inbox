import { useEffect, useMemo } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import type { BrowserSession } from "./connection";
import type { Library } from "./store";
import type { Row, SearchCatalog } from "./search";
import type { StageSummary } from "../../shared/summary";
import { displayableSummary } from "../../shared/edition";
import type { Coverage } from "../../shared/summary";

import { depthKey, rememberSummary } from "./summary-cache";
export { depthKey } from "./summary-cache";

type Delivered = { id: string; summary: StageSummary };
async function receive(
  library: Library,
  values: Delivered[],
  ids: Map<string, string>,
) {
  if (!values.length) return;
  await library.transaction(
    "rw",
    library.articleList,
    library.summaries,
    async () => {
      const mapped = values.flatMap(({ id, summary }) => {
        const local = ids.get(id);
        return local ? [{ local, id, summary }] : [];
      });
      const [rows, previous] = await Promise.all([
        library.articleList.bulkGet(mapped.map((m) => m.local)),
        library.summaries.bulkGet(
          mapped.map((m) => depthKey(m.local, "essence")),
        ),
      ]);
      for (const [i, { local, id, summary }] of mapped.entries()) {
        const row = rows[i];
        if (
          row?.summarySource !== id ||
          !row.summaryRevision ||
          !row.editionCoverage ||
          !displayableSummary(
            summary,
            row.summaryRevision,
            row.editionCoverage,
            "essence",
          )
        )
          continue;
        // Two disconnected readers may have generated different accepted
        // readings on the same engine. Follow the service's reconciled winner.
        if (JSON.stringify(previous[i]?.summary) !== JSON.stringify(summary))
          await rememberSummary(library, local, summary);
      }
    },
  );
}

// The normal feed never scans the library for summaries. On explicit filter,
// start with current local pointers and also retrieve the service's already
// accepted results (including those outside any loaded page). No generation.
export function useEssenceFilter(
  library: Library,
  session: BrowserSession | undefined,
  catalog: SearchCatalog | undefined,
  enabled: boolean,
  offline: boolean,
) {
  const pointers = useLiveQuery(async () => {
    if (!enabled) return;
    const entries = await library.summaries
      .where("key")
      .startsWith('["last-summary",')
      .toArray();
    return entries.filter(
      (e) =>
        e.summary?.depth === "essence" &&
        e.key === depthKey(e.articleId, "essence"),
    );
  }, [enabled, library]);
  const active = enabled && !!catalog;
  useEffect(() => {
    if (!active || !session || offline) return;
    let cancel = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        if (document.visibilityState !== "visible") return;
        const ids = new Map<string, string>();
        for (const a of await library.articleList.toArray())
          if (a.summarySource) ids.set(a.summarySource, a.id);
        let after = "";
        while (!cancel) {
          const data = await session!.request<{
            items: Delivered[];
            after?: string;
          }>(
            "essence-index" +
              (after ? "?after=" + encodeURIComponent(after) : ""),
          );
          if (cancel) return;
          await receive(library, data.items, ids);
          if (!data.after || data.after <= after) break;
          after = data.after;
        }
      } catch {
        /* Offline or a service being upgraded. Keep the local filter usable. */
      } finally {
        if (!cancel) timer = setTimeout(refresh, 60000);
      }
    }
    timer = setTimeout(refresh, 400);
    return () => {
      cancel = true;
      clearTimeout(timer);
    };
  }, [active, offline, session, library]);
  return useMemo(() => {
    if (!enabled || !catalog) return catalog;
    const essence = new Set<string>();
    for (const entry of pointers ?? []) {
      const a = catalog.rows.get(entry.articleId)?.a;
      if (
        a?.summarySource &&
        a.summaryRevision &&
        a.editionCoverage &&
        displayableSummary(
          entry.summary,
          a.summaryRevision,
          a.editionCoverage,
          "essence",
        )
      )
        essence.add(entry.articleId);
    }
    return { ...catalog, status: { ...catalog.status, essence } };
  }, [enabled, catalog, pointers]);
}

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
          await receive(
            library,
            values,
            new Map(batch.map(([local, source]) => [source, local])),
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
