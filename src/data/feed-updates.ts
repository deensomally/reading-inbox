import { useEffect, useMemo, useState } from "react";
import type { ListPosition } from "../navigation";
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
  const newRows = new Set<string>(),
    newLines = new Set<string>();
  for (const id of c.status.unarchived) {
    if (!shown.ids.has(id)) {
      newRows.add(id);
      unarchived.delete(id);
      acceptedEssences.delete(id);
    } else {
      const s = acceptedEssences.get(id);
      if (s && shown.lines.get(id) !== key(s)) {
        newLines.add(id);
        acceptedEssences.delete(id);
      }
    }
  }
  return {
    articles: newRows.size,
    essences: newLines.size,
    newRows,
    newLines,
    catalog:
      newRows.size || newLines.size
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
  count: number;
  apply: (position?: ListPosition) => void;
};

export function useFeedUpdates(
  catalog: SearchCatalog | undefined,
  enabled: boolean,
  inbox: boolean,
  ready: boolean,
) {
  const [shown, setShown] = useState<Snapshot>();
  const [spotlight, setSpotlight] = useState<{
    ranks: Map<string, number>;
    badges: Map<string, string>;
    back?: ListPosition;
  }>();
  if (!enabled && spotlight) setSpotlight(undefined);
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
    // The click closes over exactly the rendered batch. Later IndexedDB
    // emissions are compared against that snapshot on the next render.
    const updates = label
      ? {
          label,
          articles: pending.articles,
          count: pending.articles + pending.essences,
          apply: (back?: ListPosition) => {
            const ranks = new Map<string, number>(),
              badges = new Map<string, string>();
            for (const id of pending.newRows) ranks.set(id, 0);
            for (const id of pending.newLines) {
              ranks.set(id, 1);
              badges.set(id, catalog.acceptedEssences!.get(id)!.revision);
            }
            setSpotlight({
              ranks,
              badges,
              back: back && back.top > 1 ? back : spotlight?.back,
            });
            setShown(feedSnapshot(catalog));
          },
        }
      : undefined;
    return {
      catalog: spotlight
        ? {
            ...pending.catalog,
            liveRanks: spotlight.ranks,
            newEssences: spotlight.badges,
          }
        : pending.catalog,
      updates,
      opening: false,
      returnPlace: spotlight?.back,
      resume: () => setSpotlight(undefined),
    };
  }, [catalog, enabled, shown, inbox, spotlight]);
}
