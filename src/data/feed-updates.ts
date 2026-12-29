import { useEffect, useMemo, useState } from "react";
import type { SearchCatalog } from "./search";
import type { StageSummary } from "../../shared/summary";

// Hold only identities and comparison keys for this tab. The current catalog
// remains authoritative for withdrawals, changed grants, archives and revisions.
function key(s: StageSummary) {
  // A later audit of a visible line must never make it disappear.
  return s.revision;
}
export function feedSnapshot(c: SearchCatalog) {
  return {
    ids: new Set(c.rows.keys()),
    lines: new Map(
      Array.from(c.acceptedEssences ?? [], ([id, s]) => [id, key(s)]),
    ),
  };
}
type Snapshot = ReturnType<typeof feedSnapshot>;
export function pendingFeed(c: SearchCatalog, shown: Snapshot) {
  const unarchived = new Set(c.status.unarchived);
  const acceptedEssences = new Map(c.acceptedEssences);
  let articles = 0,
    essences = 0;
  for (const id of c.status.unarchived) {
    if (!shown.ids.has(id)) {
      articles++;
      unarchived.delete(id);
      acceptedEssences.delete(id);
    } else {
      const s = acceptedEssences.get(id);
      if (s && shown.lines.get(id) !== key(s)) {
        essences++;
        acceptedEssences.delete(id);
      }
    }
  }
  return {
    articles,
    essences,
    catalog:
      articles || essences
        ? { ...c, acceptedEssences, status: { ...c.status, unarchived } }
        : c,
  };
}
export function updateLabel(articles: number, essences: number) {
  return [
    articles && articles + " new article" + (articles === 1 ? "" : "s"),
    essences && essences + " new Essence" + (essences === 1 ? "" : "s"),
  ]
    .filter(Boolean)
    .join(" · ");
}
export type FeedUpdates = {
  label: string;
  articles: number;
  apply: () => void;
};

export function useFeedUpdates(
  catalog: SearchCatalog | undefined,
  enabled: boolean,
  inbox: boolean,
  ready: boolean,
) {
  const [shown, setShown] = useState<Snapshot>();
  if (!enabled && shown) setShown(undefined);
  // A collection is delivered in pages. Even if the user scrolls the first
  // page, wait for collection and the initial summary index before counting.
  // Allow live IDB queries to publish the last committed pointers first.
  useEffect(() => {
    if (!enabled || shown || !catalog?.essenceReady || !ready) return;
    const timer = window.setTimeout(() => setShown(feedSnapshot(catalog)), 200);
    return () => window.clearTimeout(timer);
  }, [catalog, enabled, ready, shown]);
  return useMemo(() => {
    if (!catalog || !enabled || !shown || !inbox)
      return { catalog, opening: enabled && !shown };
    const pending = pendingFeed(catalog, shown);
    const label = updateLabel(pending.articles, pending.essences);
    const updates = label
      ? {
          label,
          articles: pending.articles,
          apply: () => setShown(feedSnapshot(catalog)),
        }
      : undefined;
    return { catalog: pending.catalog, updates, opening: false };
  }, [catalog, enabled, shown, inbox]);
}
