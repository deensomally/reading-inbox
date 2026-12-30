import { useEffect, useMemo, useRef } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import type { BrowserSession } from "./connection";
import type { Library } from "./store";
import type { Row, SearchCatalog } from "./search";
import {
  betaEngine,
  qwenEngine,
  qwenEssenceEngine,
  qwenMailEngine,
  qwenFeedEngine,
  qwenPastedEngine,
  type StageSummary,
} from "../../shared/summary";
import { displayableInbox } from "../../shared/edition";
import type { Coverage } from "../../shared/summary";

import { depthKey, rememberSummary } from "./summary-cache";
export { depthKey } from "./summary-cache";

import {
  acceptSnapshots,
  readingRequest,
  type Snapshot,
} from "./summary-order";
type Delivered = { id: string; summary: StageSummary };
type Received = Delivered & { snapshot: Snapshot };

// Keep the simulation cache available in its own mode. A legacy simulated
// preview never counts as an accepted reading on a personal reader.
const reviewedEngines = new Set([
  qwenEssenceEngine,
  qwenMailEngine,
  qwenFeedEngine,
  qwenPastedEngine,
  qwenEngine,
  betaEngine,
]);
function inMode(s: StageSummary | undefined, personal: boolean) {
  return !personal || (!!s && reviewedEngines.has(s.engine));
}
async function receive(
  library: Library,
  values: Received[],
  ids: Map<string, string>,
) {
  if (!values.length) return true;
  return library.transaction(
    "rw",
    library.articleList,
    library.summaries,
    library.meta,
    async () => {
      const mapped = values.flatMap(({ id, summary, snapshot }) => {
        const local = ids.get(id);
        return local ? [{ local, id, summary, snapshot }] : [];
      });
      const [rows, previous] = await Promise.all([
        library.articleList.bulkGet(mapped.map((m) => m.local)),
        library.summaries.bulkGet(
          mapped.map((m) => depthKey(m.local, "essence")),
        ),
      ]);
      const valid = mapped.flatMap(({ local, id, summary, snapshot }, i) => {
        const row = rows[i];
        return row?.summarySource === id &&
          row.summaryRevision &&
          row.editionCoverage &&
          displayableInbox(
            summary,
            row.summaryRevision,
            row.editionCoverage,
            !!row.descriptionOnly,
          )
          ? [
              {
                local,
                summary,
                key: depthKey(local, "essence"),
                snapshot,
                previous: previous[i]?.summary,
              },
            ]
          : [];
      });
      const { accepted, retry } = await acceptSnapshots(library, valid);
      for (const [i, { local, summary, previous }] of valid.entries()) {
        if (!accepted[i]) continue;
        // Two disconnected readers may have generated different accepted
        // readings on the same engine. Follow the service's reconciled winner.
        if (JSON.stringify(previous) !== JSON.stringify(summary))
          await rememberSummary(library, local, summary);
      }
      return !retry;
    },
  );
}

// In Essences, use the same current local pointer for both membership and
// text. This avoids a frame of bare headlines, a second IDB read and a jump
// when a batch result arrives. All articles still reads only mounted cards.
export function useEssenceFilter(
  library: Library,
  session: BrowserSession | undefined,
  catalog: SearchCatalog | undefined,
  enabled: boolean,
  offline: boolean,
  personal: boolean,
  onIndexed?: () => void,
) {
  const pointers = useLiveQuery(async () => {
    if (!enabled) return;
    const entries = await library.summaries
      .where("key")
      .startsWith('["last-summary",')
      .toArray();
    return entries.flatMap((e) => {
      const s = e.summary;
      if (
        s?.depth !== "essence" ||
        !inMode(s, personal) ||
        e.key !== depthKey(e.articleId, "essence") ||
        !displayableInbox(s, s.revision, s.coverage, !!s.descriptionOnly)
      )
        return [];
      return [{ id: e.articleId, summary: s }];
    });
  }, [enabled, library, personal]);
  const cursor = useRef<
    | { session: BrowserSession; value: string; editions: Map<string, string> }
    | undefined
  >(undefined);
  // The cursor has meaning only for this browser's current id/revision
  // mapping. A delayed delivery or a restored collector can remap an id.
  const sources = useMemo(() => {
    if (!enabled || !catalog) return;
    const ids = new Map<string, string>(),
      editions = new Map<string, string>();
    for (const { a } of catalog.rows.values())
      if (a.summarySource && a.summaryRevision) {
        ids.set(a.summarySource, a.id);
        editions.set(a.id, a.summarySource + "/" + a.summaryRevision);
      }
    return { ids, editions };
  }, [enabled, catalog]);
  useEffect(() => {
    if (!sources || !session || offline) return;
    const { ids, editions } = sources;
    const prior = cursor.current;
    let since = prior?.session === session ? prior.value : "";
    // The service may have indexed a summary before the browser received
    // its article. Get just those newly mapped editions, then resume deltas.
    const changed: string[] = [];
    if (since)
      for (const [source, local] of ids) {
        if (prior?.editions.get(local) !== editions.get(local))
          changed.push(source);
      }
    if (changed.length > 64) since = "";
    let cancel = false;
    let timer: ReturnType<typeof setTimeout>;
    let fetching = false,
      again = false;
    const ready = () => {
      if (fetching) {
        again = true;
        return;
      }
      clearTimeout(timer);
      void refresh();
    };
    async function refresh() {
      fetching = true;
      let current = true;
      try {
        if (document.hidden && !onIndexed) return;
        if (since && changed.length) {
          const { value, snapshot } = await readingRequest<Delivered[]>(
            library,
            session!,
            "inbox-essences",
            { ids: changed },
          );
          if (cancel) return;
          current = await receive(
            library,
            value.map((item) => ({ ...item, snapshot })),
            ids,
          );
          if (!current || cancel) return;
          changed.length = 0;
        }
        let after = "",
          high = "";
        const buffer: Received[] = [];
        while (!cancel) {
          const params = new URLSearchParams();
          if (after) params.set("after", after);
          if (since) params.set("since", since);
          const { value: data, snapshot } = await readingRequest<{
            items: Delivered[];
            after?: string;
            cursor?: string;
          }>(
            library,
            session!,
            "essence-index" + (params.size ? "?" + params : ""),
          );
          // Advance only after every page was committed. Changes during
          // pagination will be included on the next delta pass.
          if (!after) high = data.cursor ?? "";
          if (cancel) return;
          buffer.push(...data.items.map((item) => ({ ...item, snapshot })));
          // Bound both memory and invalidations of the full filter during
          // the first retrieval. Show the first page as soon as it arrives.
          if (!after || buffer.length >= 512) {
            current = await receive(library, buffer.splice(0), ids);
            if (!current) return;
          }
          if (!data.after || data.after <= after) break;
          after = data.after;
        }
        if (!cancel) current = await receive(library, buffer, ids);
        if (!cancel && current && high) {
          since = high;
          cursor.current = { session: session!, value: high, editions };
        }
      } catch {
        /* Offline or a service being upgraded. Keep the local filter usable. */
      } finally {
        fetching = false;
        if (!cancel && current) onIndexed?.();
        if (!cancel)
          timer = setTimeout(
            refresh,
            again
              ? 0
              : document.hidden
                ? 60000
                : !current
                  ? 400
                  : since
                    ? 8000
                    : 60000,
          );
        again = false;
      }
    }
    timer = setTimeout(refresh, 120);
    const resume = () => {
      if (!document.hidden) ready();
    };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("essenceavailable", ready);
    window.addEventListener("online", ready);
    return () => {
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("essenceavailable", ready);
      window.removeEventListener("online", ready);
      cancel = true;
      clearTimeout(timer);
    };
  }, [sources, offline, session, library, onIndexed]);
  return useMemo(() => {
    if (!enabled || !catalog) return catalog;
    const acceptedEssences = new Map<string, StageSummary>();
    for (const entry of pointers ?? []) {
      const a = catalog.rows.get(entry.id)?.a;
      if (
        a?.summarySource &&
        inMode(entry.summary, personal) &&
        (entry.summary.pasted ||
          entry.summary.recovered ||
          entry.summary.newsletter ||
          !!a.descriptionOnly === !!entry.summary.descriptionOnly) &&
        a.summaryRevision === entry.summary.revision &&
        a.editionCoverage === entry.summary.coverage
      )
        acceptedEssences.set(entry.id, entry.summary);
    }
    return {
      ...catalog,
      essenceReady: pointers !== undefined,
      acceptedEssences,
      status: { ...catalog.status, essence: new Set(acceptedEssences.keys()) },
    };
  }, [enabled, catalog, pointers, personal]);
}

// Only fetch completed summaries for the displayed result page. A slow service
// never holds up the metadata query, first paint, keyboard navigation or Back.
export function useInboxEssences(
  library: Library,
  session: BrowserSession | undefined,
  rows: Row[],
  offline: boolean,
  personal: boolean,
) {
  const page = JSON.stringify(
    rows.flatMap(({ a }) =>
      a.summarySource && a.summaryRevision && a.editionCoverage
        ? [
            [
              a.id,
              a.summarySource,
              a.summaryRevision,
              a.editionCoverage,
              a.descriptionOnly ? "feed" : "reading",
            ],
          ]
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
        inMode(entry?.summary, personal) &&
        displayableInbox(
          entry?.summary,
          refs[i][2],
          refs[i][3] as Coverage,
          refs[i][4] === "feed",
        )
          ? [[refs[i][0], entry.summary] as const]
          : [],
      ),
    );
  }, [library, page, personal]);
  useEffect(() => {
    if (!session || offline || page === "[]") return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const received = new Map<string, number>();
    let emptyChecks = 0;
    async function refresh() {
      let complete = false;
      try {
        if (document.visibilityState !== "visible") return;
        const refs = (JSON.parse(page) as string[][]).filter(
          ([, id]) => (received.get(id) ?? 0) <= Date.now(),
        );
        let available = 0;
        for (let i = 0; active && i < refs.length; i += 64) {
          const batch = refs.slice(i, i + 64);
          const { value: values, snapshot } = await readingRequest<Delivered[]>(
            library,
            session!,
            "inbox-essences",
            { ids: batch.map((r) => r[1]) },
          );
          if (!active) return;
          const current = await receive(
            library,
            values.map((item) => ({ ...item, snapshot })),
            new Map(batch.map(([local, source]) => [source, local])),
          );
          if (current) {
            available += values.length;
            for (const { id } of values) received.set(id, Date.now() + 60000);
          }
        }
        complete = available === refs.length;
        emptyChecks = available ? 0 : Math.min(4, emptyChecks + 1);
      } catch {
        /* A disconnected service leaves already delivered previews usable. */
      } finally {
        if (active)
          timer = setTimeout(
            refresh,
            complete ? 60000 : emptyChecks >= 4 ? 12000 : 4000,
          );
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
