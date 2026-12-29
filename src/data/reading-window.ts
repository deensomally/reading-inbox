import { useEffect, useRef, type RefObject } from "react";
import type { BrowserSession } from "./connection";
import {
  candidates,
  type SearchCatalog,
  type SearchOptions,
  type Row,
} from "./search";
import type { Collection } from "./model";
import {
  candidateLimit,
  windowLifetime,
  type PreparationHint,
  type PreparedWindow,
  type Demand,
} from "../../shared/preparation";

export type ReadingView = {
  catalog: SearchCatalog;
  ordered: Row[];
  collection: Collection;
  options: SearchOptions;
  terms: Set<string>[];
  expanded?: Set<string>;
};
type Horizon = { ids: string[]; until: number };
type Direction = 1 | -1;

// Per mounted library. A return from an article or a short visit to a menu
// should neither occupy another window on home nor replace an existing batch.
export type PreparationTab = {
  id?: string;
  horizon?: Horizon & { scope: string; initial: number; batch: number };
  pending?: Promise<void>;
};

// Work from the same complete ordered matches used for paging. In particular,
// never assume adjacent database rows belong in a publication or search.
export function nextWindow(
  view: ReadingView,
  anchor: string,
  direction: Direction,
  previous?: Horizon,
) {
  const { catalog, ordered, collection, options, terms, expanded } = view;
  const at = ordered.findIndex((row) => row.a.id === anchor);
  if (at < 0) return;
  const ids = candidates(catalog, collection, options, terms);
  let start = at;
  const positions = new Map(previous?.ids.map((id, i) => [id, i]));
  const prior = previous
    ? ordered.flatMap((r, i) => (positions.has(r.a.id) ? [i] : []))
    : [];
  // Don't treat a long gap skipped by a fling as part of the buffer.
  // Keep the new work to one batch and retire the old, disjoint range.
  const jumped =
    prior.length > 0 && (at < prior[0] - 1 || at > prior.at(-1)! + 1);
  if (prior.length && !jumped) {
    const edge = direction === 1 ? prior.at(-1)! : prior[0];
    const near = Math.floor(prior.length * 0.2);
    if (
      direction === 1 ? at < prior[prior.length - 1 - near] : at > prior[near]
    )
      return;
    start = direction === 1 ? Math.max(at, edge + 1) : Math.min(at, edge - 1);
  }
  const editions: Demand["editions"] = [],
    local: string[] = [];
  for (
    let i = start;
    i >= 0 && i < ordered.length && editions.length < candidateLimit;
    i += direction
  ) {
    const { a, s } = ordered[i];
    if (
      !ids.has(a.id) ||
      s.opened ||
      (expanded && !expanded.has(a.publication)) ||
      a.descriptionOnly ||
      !a.summarySource ||
      !a.summaryRevision ||
      !a.editionCoverage
    )
      continue;
    editions.push({ id: a.summarySource, revision: a.summaryRevision });
    local.push(a.id);
  }
  if (editions.length || !prior.length || jumped)
    return {
      editions,
      local,
      extend: !!prior.length,
      ...(jumped && { replace: true }),
    };
}
function visibleId(el: HTMLElement) {
  const bounds = el.getBoundingClientRect();
  for (const row of el.querySelectorAll<HTMLElement>("[data-article-id]")) {
    const rect = row.getBoundingClientRect();
    if (rect.top >= bounds.bottom) break;
    if (rect.bottom > bounds.top + Math.min(70, bounds.height / 3))
      return row.dataset.articleId;
  }
}
export const settleMs = 1500;
export function useReadingWindow(
  tab: RefObject<PreparationTab>,
  pane: RefObject<HTMLDivElement | null>,
  session: BrowserSession | undefined,
  view: ReadingView | undefined,
  active: boolean,
) {
  const latest = useRef(view);
  useEffect(() => {
    latest.current = view;
  }, [view]);
  const scope =
    view &&
    JSON.stringify([
      view.collection,
      view.options,
      view.expanded && [...view.expanded],
    ]);
  useEffect(() => {
    const changed = () => {
      tab.current.horizon = undefined;
    };
    window.addEventListener("preparationchange", changed);
    return () => window.removeEventListener("preparationchange", changed);
  }, [tab]);
  useEffect(() => {
    const el = pane.current;
    if (!active || !session || !el || !scope) return;
    const state = tab.current;
    state.id ??= crypto.randomUUID();
    let timeout: number,
      closed = false,
      epoch = 0,
      lastTop = el.scrollTop,
      direction: Direction = 1;
    let hint: PreparationHint | undefined,
      expires = 0,
      gestureUntil = 0;
    const available = () =>
      !closed && !document.hidden && !document.querySelector("dialog[open]");
    async function settle(ticket: number) {
      if (!available() || ticket !== epoch) return;
      try {
        if (!hint || Date.now() >= expires) {
          hint = await session!.request<PreparationHint>("preparation/window");
          expires = Date.now() + 60000;
        }
        const current = latest.current;
        if (!hint.active || !current || !available() || ticket !== epoch)
          return;
        const anchor = !current.options.essence && visibleId(el!);
        const previous = state.horizon;
        const prior =
          previous &&
          previous.scope === scope &&
          previous.until > Date.now() &&
          previous.initial === hint.initial &&
          previous.batch === hint.batch
            ? previous
            : undefined;
        // A settled empty selection (including Essence-only) retracts
        // the previous view without disclosing any unrelated candidate.
        const plan = anchor
          ? nextWindow(current, anchor, prior ? direction : 1, prior)
          : previous?.ids.length
            ? { editions: [], local: [], extend: false, replace: undefined }
            : undefined;
        if (!plan) return;
        const { local, ...input } = plan;
        const result = await session!.request<PreparedWindow>(
          "preparation/window",
          "POST",
          { view: state.id, ...input },
        );
        if (!result.positions.length) {
          if (!input.extend || input.replace) state.horizon = undefined;
          return;
        }
        const ids = result.positions.map((i) => local[i]).filter(Boolean);
        if (prior && plan.extend && !input.replace)
          ids.push(...prior.ids.slice(0, hint.initial));
        state.horizon = {
          initial: hint.initial,
          batch: hint.batch,
          ids,
          scope: scope!,
          until: Date.now() + windowLifetime,
        };
      } catch {
        /* Reading never depends on the home connection. */
      }
    }
    const schedule = () => {
      epoch++;
      clearTimeout(timeout);
      if (!document.hidden)
        timeout = window.setTimeout(() => {
          // Do not let a slower, older POST replace a newer window. A queued
          // intent is rechecked for visibility and scroll activity at dispatch.
          const ticket = epoch;
          state.pending = (state.pending ?? Promise.resolve()).then(() =>
            settle(ticket),
          );
        }, settleMs);
    };
    const gesture = () => {
      gestureUntil = performance.now() + 2000;
    };
    const scroll = () => {
      if (performance.now() > gestureUntil) return;
      gestureUntil = performance.now() + 450;
      const delta = el.scrollTop - lastTop;
      if (Math.abs(delta) > 12) {
        direction = delta > 0 ? 1 : -1;
        lastTop = el.scrollTop;
      }
      schedule();
    };
    const changed = () => {
      expires = 0;
      schedule();
    };
    schedule();
    for (const event of ["wheel", "touchmove", "pointerdown", "keydown"])
      el.addEventListener(event, gesture, { passive: true });
    el.addEventListener("scroll", scroll, { passive: true });
    document.addEventListener("visibilitychange", schedule);
    window.addEventListener("readingdialogclose", schedule);
    window.addEventListener("preparationchange", changed);
    window.addEventListener("online", schedule);
    return () => {
      closed = true;
      clearTimeout(timeout);
      for (const event of ["wheel", "touchmove", "pointerdown", "keydown"])
        el.removeEventListener(event, gesture);
      el.removeEventListener("scroll", scroll);
      document.removeEventListener("visibilitychange", schedule);
      window.removeEventListener("readingdialogclose", schedule);
      window.removeEventListener("preparationchange", changed);
      window.removeEventListener("online", schedule);
    };
  }, [active, scope, session, pane, tab]);
}
