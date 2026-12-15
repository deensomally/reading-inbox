import {
  Component,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  pageSize,
  type Row,
  type resultPage,
  type SearchOptions,
} from "../data/search";
import type { ListPosition } from "../navigation";
import type { BrowserSession } from "../data/connection";
import type { Library } from "../data/store";
import { publisherPassagesOnly } from "../data/verbatim";
import { useInboxEssences } from "../data/inbox-essences";
import { FeedEntry, type EntryAction } from "./FeedEntry";
import { PublicationGroup } from "./PublicationGroup";

type Pane = RefObject<HTMLDivElement | null>;
type Page = ReturnType<typeof resultPage>;
type Anchor = NonNullable<ListPosition["anchor"]>;

function topInset(el: HTMLElement) {
  return el.parentElement?.hasAttribute("data-away")
    ? 0
    : (el.previousElementSibling?.clientHeight ?? 0);
}
export function firstVisible(pane: HTMLElement): Anchor | undefined {
  const bounds = pane.getBoundingClientRect();
  const start = bounds.top + topInset(pane);
  for (const el of pane.querySelectorAll<HTMLElement>("[data-article-id]")) {
    const rect = el.getBoundingClientRect();
    if (rect.top >= bounds.bottom) break;
    if (rect.bottom <= start) continue;
    // The bottom margin of an offscreen row is not a reading anchor.
    const text =
      el.querySelector(".entry-length") ??
      el.querySelector(".inbox-essence") ??
      el.querySelector("h2");
    if (!text || text.getBoundingClientRect().bottom > start)
      return { id: el.dataset.articleId!, offset: rect.top - bounds.top };
  }
}
export function captureList(pane: HTMLElement, focus?: string): ListPosition {
  const anchor = firstVisible(pane);
  // Only the mounted blocks, never article contents. Reserve their space
  // during the brief IndexedDB read on Back or after discard.
  const measured = new Map(
    [...pane.querySelectorAll<HTMLElement>("[data-article-id]")].map((el) => [
      el.dataset.articleId!,
      el.getBoundingClientRect().height,
    ]),
  );
  const ids = [...measured.keys()];
  const current = focus ?? anchor?.id ?? ids[0] ?? "";
  const at = ids.indexOf(current);
  return {
    focus: current,
    neighbours: [ids[at + 1], ids[at - 1]].filter(Boolean),
    anchor,
    measured,
    top: pane.scrollTop,
    hidden: !!pane.parentElement?.hasAttribute("data-away"),
    search: !!pane.parentElement?.querySelector(".reading-search"),
  };
}
export function moveTo(pane: HTMLElement, anchor?: Anchor) {
  if (!anchor) return false;
  const target = document
    .getElementById("row-" + anchor.id)
    ?.closest(".feed-entry");
  if (!target) return false;
  const delta =
    target.getBoundingClientRect().top -
    pane.getBoundingClientRect().top -
    anchor.offset;
  if (Math.abs(delta) > 0.5) {
    pane.scrollTop += delta;
    pane.dataset.adjusted = String(pane.scrollTop);
  }
  return (
    Math.abs(
      target.getBoundingClientRect().top -
        pane.getBoundingClientRect().top -
        anchor.offset,
    ) < 1
  );
}

type Place = {
  anchor?: Anchor;
  focus?: { id: string; button: boolean };
};
// Capture before React mutates the DOM. Browser anchoring alone can pick a
// changing summary, a spacer or a different group as its reference node.
class KeepPlace extends Component<{
  pane: Pane;
  recover: (id: string) => boolean;
  children: ReactNode;
}> {
  private waiting?: Place;
  getSnapshotBeforeUpdate() {
    const pane = this.props.pane.current;
    if (!pane || (pane.scrollTop === 0 && !pane.querySelector(".feed-entry")))
      return null;
    const active = document.activeElement;
    const focused = active?.closest<HTMLElement>("[data-article-id]");
    return (
      this.waiting ?? {
        anchor: firstVisible(pane),
        focus:
          focused && pane.contains(focused)
            ? {
                id: focused.dataset.articleId!,
                button: active!.matches("button"),
              }
            : undefined,
      }
    );
  }
  componentDidUpdate(_: unknown, __: unknown, snapshot: Place | null) {
    this.waiting = undefined;
    const pane = this.props.pane.current;
    if (!snapshot || !pane) return;
    const { anchor, focus } = snapshot;
    if (anchor && !moveTo(pane, anchor) && this.props.recover(anchor.id)) {
      this.waiting = snapshot;
      return;
    }
    // Crossing a block boundary remounts a row, even when its key is
    // unchanged. Don't steal focus if the user has moved to another control.
    if (focus && document.activeElement === document.body) {
      const link = document.getElementById("row-" + focus.id);
      if (!link && this.props.recover(focus.id)) this.waiting = snapshot;
      else
        (focus.button
          ? link
              ?.closest(".feed-entry")
              ?.querySelector<HTMLButtonElement>(".entry-actions")
          : link
        )?.focus({ preventScroll: true });
    }
  }
  render() {
    return this.props.children;
  }
}

type Block = { key: string; rows: Row[] };
function chunks(rows: Row[], group: number) {
  const blocks: Block[] = [];
  for (let i = 0; i < rows.length; i += 20)
    blocks.push({ key: group + "-" + i, rows: rows.slice(i, i + 20) });
  return blocks;
}
export function FeedPages({
  pane,
  library,
  session,
  offline,
  personal,
  page,
  options,
  action,
  resize,
  position,
  restore,
  reveal,
  automatic,
}: {
  pane: Pane;
  library: Library;
  session?: BrowserSession;
  offline: boolean;
  personal: boolean;
  page: Page;
  options: SearchOptions;
  action: EntryAction;
  resize: (size: number, name?: string) => void;
  position?: ListPosition;
  restore: () => void;
  reveal: (id: string) => boolean;
  automatic: boolean;
}) {
  const sections = useMemo(
    () =>
      options.grouped
        ? page.groups.map((group, index) => chunks(group.rows, index))
        : [chunks(page.rows, 0)],
    [page, options.grouped],
  );
  const blocks = useMemo(() => sections.flat(), [sections]);
  const virtual = page.rows.length > 2 * pageSize;
  const [mounted, setMounted] = useState(() => {
    const anchor = position?.anchor?.id ?? position?.focus;
    const target = Math.max(
      0,
      blocks.findIndex((b) => b.rows.some((r) => r.a.id === anchor)),
    );
    return new Set(
      blocks.slice(Math.max(target - 1, 0), target + 2).map((b) => b.key),
    );
  });
  const [heights] = useState(() => new Map(position?.measured));
  // Keep the tail rendered too, so dragging to the end can never land
  // in a spacer while the observer catches up on a fast fling.
  const visible = useMemo(() => {
    const keep = new Set(mounted),
      last = blocks.at(-1)?.key;
    if (last) keep.add(last);
    // New arrivals can move a saved place past the loaded edge *while*
    // the reader is open. Re-identify its blocks on the expanded page.
    if (position)
      for (const b of blocks) {
        if (
          b.rows.some(
            ({ a }) => a.id === position.focus || a.id === position.anchor?.id,
          )
        )
          keep.add(b.key);
      }
    return keep;
  }, [blocks, mounted, position]);
  const live = useMemo(
    () =>
      virtual
        ? blocks.flatMap((b) => (visible.has(b.key) ? b.rows : []))
        : page.rows,
    [blocks, visible, virtual, page],
  );
  const cached = useInboxEssences(
    library,
    session,
    publisherPassagesOnly ? [] : live,
    offline || !!options.essence,
    personal,
  );
  useLayoutEffect(() => {
    const el = pane.current;
    if (!el) return;
    // Dimensions are measured only for renders, never per scroll frame.
    for (const entry of el.querySelectorAll<HTMLElement>("[data-article-id]"))
      heights.set(
        entry.dataset.articleId!,
        entry.getBoundingClientRect().height,
      );
  }, [pane, live, heights, cached]);
  useLayoutEffect(() => {
    // On a short list the first scroll can be clamped while local Essences
    // are loading. Re-apply the saved anchor before painting their text.
    if (cached) restore();
  }, [cached, restore]);
  useEffect(() => {
    const root = pane.current;
    if (!root) return;
    if (!virtual) {
      // Carry the previous blocks across the first 80 → 120 transition
      // so visible rows are never swapped for estimated gaps.
      setMounted((previous) =>
        previous.size === blocks.length &&
        blocks.every((b) => previous.has(b.key))
          ? previous
          : new Set(blocks.map((b) => b.key)),
      );
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        setMounted((previous) => {
          const next = new Set(previous);
          for (const entry of entries) {
            const el = entry.target as HTMLElement;
            const key = el.dataset.block!;
            if (entry.isIntersecting || el.contains(document.activeElement))
              next.add(key);
            else next.delete(key);
          }
          for (const key of next)
            if (!blocks.some((b) => b.key === key)) next.delete(key);
          return next.size === previous.size &&
            [...next].every((k) => previous.has(k))
            ? previous
            : next;
        });
      },
      { root, rootMargin: "2000px 0px" },
    );
    for (const block of root.querySelectorAll("[data-block]"))
      observer.observe(block);
    return () => observer.disconnect();
  }, [blocks, virtual, pane]);
  useEffect(() => {
    const root = pane.current;
    if (!root || !automatic) return;
    // Keep the manual control operable, including when tabbing through a
    // long list. Do not auto-expand a collapsed publication.
    const pending = new Map<Element, number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const button = entry.target as HTMLButtonElement;
          clearTimeout(pending.get(button));
          if (entry.isIntersecting)
            pending.set(
              button,
              window.setTimeout(() => {
                if (
                  button.isConnected &&
                  button !== document.activeElement &&
                  !document.hidden
                )
                  button.click();
              }, 140),
            );
        }
      },
      { root, rootMargin: "0px 0px 850px" },
    );
    for (const more of root.querySelectorAll(".load-more"))
      observer.observe(more);
    return () => {
      observer.disconnect();
      pending.forEach((t) => clearTimeout(t));
    };
  }, [automatic, pane, page]);
  const showLength = options.sort === "shortest" || options.sort === "longest";
  function renderBlock({ key, rows }: Block) {
    const gap = virtual && !visible.has(key);
    return (
      <div
        key={key}
        data-block={key}
        style={
          gap
            ? {
                height: rows.reduce(
                  (n, r) => n + (heights.get(r.a.id) ?? 140),
                  0,
                ),
              }
            : undefined
        }
      >
        {!gap &&
          rows.map((row) => {
            const s = cached?.get(row.a.id);
            return (
              <FeedEntry
                row={row}
                key={row.a.id}
                collection={page.collection}
                returnHeight={
                  !cached ? position?.measured?.get(row.a.id) : undefined
                }
                showLength={showLength}
                action={action}
                essence={
                  s &&
                  s.revision === row.a.summaryRevision &&
                  s.coverage === row.a.editionCoverage
                    ? s
                    : undefined
                }
              />
            );
          })}
      </div>
    );
  }
  function recover(id: string) {
    // Delivery can push an established article past a page or block edge.
    // Expand just enough to keep that same anchor before the next paint.
    const block = blocks.find((b) => b.rows.some((row) => row.a.id === id));
    if (block && virtual && !visible.has(block.key)) {
      setMounted((previous) => new Set(previous).add(block.key));
      return true;
    }
    return reveal(id);
  }
  return (
    <KeepPlace pane={pane} recover={recover}>
      {options.grouped
        ? page.groups.map((group, i) => (
            <PublicationGroup
              key={group.name}
              group={group}
              resize={(size) => resize(size, group.name)}
            >
              {sections[i].map(renderBlock)}
            </PublicationGroup>
          ))
        : sections[0].map(renderBlock)}
      {!options.grouped && page.total > page.rows.length && (
        <button
          className="secondary load-more"
          onClick={() => resize(page.rows.length + pageSize)}
        >
          Show more articles
        </button>
      )}
    </KeepPlace>
  );
}
