import {
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
  type ReactNode,
} from "react";
import type { FeedUpdates } from "../data/feed-updates";
import {
  ArrowUp,
  ArrowDownWideNarrow,
  BookOpen,
  Menu,
  Search,
  X,
} from "lucide-react";
import {
  type Row,
  type SearchCatalog,
  type SearchOptions,
  acrossLibrary,
  candidates,
  pageSize,
  defaults,
  type resultPage,
} from "../data/search";
import { useReadingWindow, type PreparationTab } from "../data/reading-window";
import { listUrl, navigate, type ListPosition } from "../navigation";
import { publisherPassagesOnly } from "../data/verbatim";
import type { BatchSize } from "../../shared/manual";
import { useBatch, type DefaultFeed } from "../data/manual-batch";
import {
  BatchButton,
  PrepareButton,
  PrepareMore,
  WaitingRoom,
  useWaiting,
} from "./EssenceBatch";
import { ReadingMenu, type Feeds } from "./ReadingMenu";
import { InboxControls, SortOrder } from "./InboxControls";
import { useArticleActions } from "./ArticleActions";
import { FeedPages, moveTo, captureList } from "./FeedPages";

function automaticPages() {
  try {
    return localStorage.getItem("reading-box.load-more") !== "manual";
  } catch {
    return true;
  }
}
export function ReadingFeed({
  feeds,
  defaultFeed,
  changeFeed,
  selected,
  updates,
  returnPlace,
  resume,
  opening,
  preparation,
  blocked,
  pane,
  options,
  catalog,
  ordered,
  terms,
  page,
  resize,
  change,
  rememberFeed,
  clear,
  actions,
  manage,
  offline,
  position,
  openOriginal,
  children,
}: {
  feeds: Feeds;
  defaultFeed: DefaultFeed;
  changeFeed: (value: DefaultFeed) => void;
  selected?: string;
  updates?: FeedUpdates;
  returnPlace?: ListPosition;
  resume?: () => void;
  opening: boolean;
  preparation: RefObject<PreparationTab>;
  blocked: boolean;
  pane: RefObject<HTMLDivElement | null>;
  options: SearchOptions;
  catalog: SearchCatalog;
  ordered: Row[];
  terms: Set<string>[];
  page: ReturnType<typeof resultPage>;
  resize: (size: number, name?: string) => void;
  change: (patch: Partial<SearchOptions>) => void;
  rememberFeed: () => void;
  clear: () => void;
  actions: () => void;
  manage: () => void;
  offline: boolean;
  position?: ListPosition;
  openOriginal: (id: string) => void;
  children?: ReactNode;
}) {
  const collection = page.collection;
  const [menu, setMenu] = useState(false);
  const [automatic, setAutomatic] = useState(automaticPages);
  const [search, setSearch] = useState(position?.search ?? false);
  const bar = useRef<HTMLElement>(null),
    menuButton = useRef<HTMLButtonElement>(null),
    searchButton = useRef<HTMLButtonElement>(null);
  const { library, collector, local } = feeds;
  const disconnected = offline && !collector.onLaptop;
  const single = defaultFeed === "single";
  const showModes = feeds.paired && !publisherPassagesOnly && !single;
  const manual = feeds.paired && !publisherPassagesOnly && local;
  const batch = useBatch(manual ? collector.session : undefined);
  // A publication with no Essences may never scroll. Persist the exact list
  // when entering progress, before a reload can lose the scope of the next tap.
  useLayoutEffect(() => {
    if (batch.open) rememberFeed();
  }, [batch.open, rememberFeed]);
  const waiting = useWaiting();
  const { action, actions: articleActions } = useArticleActions(
    library,
    catalog,
    collection,
    openOriginal,
  );
  const active =
    page.text === options.text &&
    (!options.essence || catalog.essenceReady !== false);
  // Manual preparation follows the full filter, independently of which
  // pages or publication groups are on screen.
  const prepare =
    manual && active && catalog.rows.size > 0
      ? {
          control: batch,
          start: (size: BatchSize) =>
            batch.start({ catalog, ordered, options, terms, collection }, size),
        }
      : undefined;
  const custom =
    acrossLibrary(options) || options.sort !== defaults.sort || options.grouped;
  useReadingWindow(
    preparation,
    pane,
    collector.session,
    {
      catalog,
      ordered,
      options,
      terms,
      collection,
      expanded: options.grouped
        ? new Set(page.groups.filter((g) => g.limit).map((g) => g.name))
        : undefined,
    },
    local &&
      active &&
      !blocked &&
      !disconnected &&
      !publisherPassagesOnly &&
      !menu,
  );
  function reveal() {
    pane.current?.parentElement?.removeAttribute("data-away");
  }
  const keepTop = useRef(false);
  const focusSearch = useRef(false);
  function toggleSearch() {
    keepTop.current = pane.current?.scrollTop === 0;
    reveal();
    focusSearch.current = !search;
    setSearch(!search);
    if (search) searchButton.current?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    const header = bar.current!,
      el = pane.current!;
    const measure = () =>
      el.parentElement!.style.setProperty(
        "--feed-inset",
        header.offsetHeight + "px",
      );
    measure();
    // Send the very next keystroke (including Undo) to the input. Waiting
    // a frame leaves focus on the toggle and can undo an article action.
    if (search && focusSearch.current) {
      focusSearch.current = false;
      header.querySelector("input")?.focus({ preventScroll: true });
    }
    if (keepTop.current) {
      el.scrollTop = 0;
      keepTop.current = false;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, [pane, search]);
  function revealArticle(id: string) {
    const name = options.grouped
      ? catalog.rows.get(id)?.a.publication
      : undefined;
    const group =
      name !== undefined ? page.groups.find((g) => g.name === name) : undefined;
    const loaded = group ?? page;
    if (
      !active ||
      loaded.rows.length >= loaded.total ||
      (options.grouped && !group?.limit)
    )
      return false;
    const ids = candidates(catalog, collection, options, terms);
    if (!ids.has(id)) return false;
    let index = 0;
    for (const { a } of ordered) {
      if (a.id === id) break;
      if ((name === undefined || a.publication === name) && ids.has(a.id))
        index++;
    }
    const size = pageSize * Math.ceil((index + 16) / pageSize);
    if (size <= loaded.rows.length) return false;
    resize(size, name);
    return true;
  }
  const returnToTop = useRef(false);
  useLayoutEffect(() => {
    if (!returnToTop.current) return;
    returnToTop.current = false;
    reveal();
    pane.current?.scrollTo({
      top: 0,
      // Virtual block measurements can interrupt a long native animation.
      behavior:
        page.rows.length > pageSize * 2 ||
        matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "instant"
          : "smooth",
    });
  });
  const initial = useRef(position);
  const [jump, setJump] = useState<ListPosition>();
  function restore(ready = false) {
    const el = pane.current,
      saved = initial.current;
    if (!active || !el || !saved) return;
    el.parentElement!.toggleAttribute("data-away", saved.hidden);
    let restored = false;
    for (const anchor of [saved.anchor, ...(saved.alternatives ?? [])]) {
      if (!anchor) continue;
      if (!moveTo(el, anchor)) {
        if (revealArticle(anchor.id)) return;
        // A clamped scroll at the beginning or end is already the
        // closest possible placement for a surviving row.
        if (!document.getElementById("row-" + anchor.id)) continue;
      }
      restored = true;
      break;
    }
    let target: HTMLElement | null = null,
      focusId: string | undefined;
    for (const id of [saved.focus, ...(saved.neighbours ?? [])]) {
      target = document.getElementById("row-" + id);
      if (target) {
        focusId = id;
        break;
      }
      if (revealArticle(id)) return;
    }
    if (!restored) {
      if (focusId)
        moveTo(el, {
          id: focusId,
          offset: Math.max(
            bar.current?.offsetHeight ?? 0,
            saved.anchor?.offset ?? 0,
          ),
        });
      else {
        el.scrollTop = saved.top;
        el.dataset.adjusted = String(el.scrollTop);
      }
    }
    if (!selected)
      (target ?? menuButton.current)?.focus({ preventScroll: true });
    if (ready) {
      initial.current = undefined;
      if (jump) setJump(undefined);
    }
  }
  useLayoutEffect(() => restore());
  useLayoutEffect(() => {
    if (!initial.current) return;
    const el = pane.current!;
    const cancel = () => {
      initial.current = undefined;
    };
    const events = ["wheel", "touchstart", "pointerdown", "keydown"];
    for (const event of events)
      el.addEventListener(event, cancel, { passive: true });
    return () => {
      for (const event of events) el.removeEventListener(event, cancel);
    };
  }, [pane]);
  useLayoutEffect(() => {
    const el = pane.current!,
      container = el.parentElement!;
    let top = el.scrollTop,
      travel = 0;
    const scroll = () => {
      const y = Math.max(0, el.scrollTop),
        delta = y - top;
      top = y;
      const adjusted = el.dataset.adjusted;
      if (adjusted) {
        delete el.dataset.adjusted;
        if (Math.abs(Number(adjusted) - y) < 1) {
          travel = 0;
          return;
        }
      }
      if (y < 4 || bar.current?.matches(":focus-within:has(:focus-visible)")) {
        container.removeAttribute("data-away");
        travel = 0;
        return;
      }
      if (!delta) return;
      travel = Math.sign(travel) === Math.sign(delta) ? travel + delta : delta;
      if (travel > 48 && y > (bar.current?.offsetHeight ?? 56)) {
        container.setAttribute("data-away", "");
        travel = 0;
      } else if (travel < -22) {
        container.removeAttribute("data-away");
        travel = 0;
      }
    };
    el.addEventListener("scroll", scroll, { passive: true });
    return () => el.removeEventListener("scroll", scroll);
  }, [pane]);

  const close = () => {
    setMenu(false);
    menuButton.current?.focus({ preventScroll: true });
  };
  const modes = showModes && (
    <div className="feed-modes" role="group" aria-label="Feed">
      <button
        aria-pressed={!!options.essence}
        onClick={() => {
          if (!options.essence) change({ essence: true });
        }}
      >
        Essences
      </button>
      <button
        aria-pressed={!options.essence}
        onClick={() => {
          if (options.essence) change({ essence: false });
        }}
      >
        All articles
      </button>
      {prepare && <PrepareButton {...prepare} />}
    </div>
  );
  return (
    <section className="feed-screen" aria-label={collection + " articles"}>
      <header
        ref={bar}
        className="reading-bar"
        onFocus={reveal}
        onKeyDown={(e) => {
          if (
            e.key === "Escape" &&
            search &&
            !document.querySelector("dialog[open]")
          )
            toggleSearch();
        }}
      >
        <div className="reading-bar-line">
          <button
            className="icon-btn"
            ref={menuButton}
            aria-label="Open menu"
            aria-haspopup="dialog"
            onClick={() => setMenu(true)}
          >
            <Menu />
          </button>
          {batch.running || batch.busy ? (
            <div className="active-batch">
              <h1 className="sr-only">Reading Box</h1>
              <BatchButton control={batch} />
            </div>
          ) : (
            <h1>
              <BookOpen aria-hidden="true" />
              Reading Box
            </h1>
          )}
          <button
            ref={searchButton}
            className={"icon-btn" + (custom ? " narrowed" : "")}
            aria-label={search ? "Close search" : "Search and filter"}
            aria-expanded={search}
            onClick={toggleSearch}
          >
            {search ? <X /> : <Search />}
          </button>
        </div>

        {search && (
          <div className="reading-search">
            <InboxControls
              live={!publisherPassagesOnly && !single}
              catalog={catalog}
              options={options}
              terms={terms}
              change={change}
              clear={clear}
              collection={collection}
              total={page.total}
            />
            <div className="list-meta">
              <span>
                <span
                  className="count"
                  role="status"
                  aria-label={
                    page.text
                      ? page.total +
                        (page.total === 1 ? " match for " : " matches for ") +
                        page.text
                      : page.total + " articles"
                  }
                >
                  {page.total}
                </span>
                {collection === "Inbox" && acrossLibrary(options)
                  ? " across your library"
                  : " in " + collection}
              </span>
              {single && prepare && <PrepareButton {...prepare} />}
              <div className="quick-sort">
                <ArrowDownWideNarrow aria-hidden="true" />
                <SortOrder sort={options.sort} change={change} />
              </div>
            </div>
          </div>
        )}
      </header>
      <div className="feed-updates" aria-live="polite" aria-atomic="true">
        {updates && (
          <button
            type="button"
            onClick={() => {
              initial.current = undefined;
              returnToTop.current = true;
              const saved = pane.current
                ? captureList(pane.current)
                : undefined;
              if (updates.count > page.rows.length)
                resize(pageSize * Math.ceil(updates.count / pageSize));
              pane.current?.focus({ preventScroll: true });
              updates.apply(saved);
            }}
          >
            <ArrowUp aria-hidden="true" />
            {updates.label}
          </button>
        )}
      </div>
      {returnPlace && resume && (
        <button
          className="return-place"
          type="button"
          onClick={() => {
            initial.current = returnPlace;
            setJump(returnPlace);
            pane.current?.focus({ preventScroll: true });
            resume();
          }}
        >
          Back to reading
        </button>
      )}
      {manual && modes && <div className="feed-tools">{modes}</div>}
      <div
        ref={pane}
        className="list-scroll"
        aria-label={collection}
        role="region"
        tabIndex={0}
        aria-busy={!active || opening}
      >
        <div className="feed-column">
          {!manual && modes}
          {!search && (custom || collection !== "Inbox") && (
            <div className="feed-context">
              <button onClick={toggleSearch}>
                {options.publication || collection} ·{" "}
                {page.total.toLocaleString()}
                {custom && !options.publication
                  ? page.total === 1
                    ? " result"
                    : " results"
                  : ""}
              </button>
              {custom && <button onClick={clear}>Clear all filters</button>}
            </div>
          )}
          <FeedPages
            // A prefix often returns the very same first page. Reuse its
            // rows and live Essence query while typing. Grouped results
            // have their own disclosure and paging state for each search.
            key={JSON.stringify([
              collection,
              { ...options, text: options.grouped ? page.text : "" },
            ])}
            page={page}
            selected={selected}
            pane={pane}
            library={library}
            action={action}
            position={jump ?? position}
            newEssences={catalog.newEssences}
            promoted={!!catalog.liveRanks}
            restore={() => restore(true)}
            session={collector.session}
            personal={feeds.personalBeta}
            acceptedEssences={catalog.acceptedEssences}
            brief={
              publisherPassagesOnly || !!collector.depths.choices?.brief.enabled
            }
            offline={disconnected || publisherPassagesOnly}
            options={options}
            resize={resize}
            reveal={revealArticle}
            automatic={automatic}
          />
          {children}
          {prepare && options.essence && (
            <PrepareMore empty={!page.total} {...prepare} />
          )}
        </div>
      </div>
      {batch.open && (
        <WaitingRoom
          control={batch}
          library={library}
          openOriginal={openOriginal}
          waiting={waiting}
        />
      )}
      {menu && (
        <ReadingMenu
          feeds={feeds}
          collection={collection}
          catalog={catalog}
          close={close}
          actions={() => {
            close();
            if (active) actions();
          }}
          manage={() => {
            close();
            manage();
          }}
          select={(target, publication) => {
            close();
            change({
              ...defaults,
              essence: options.essence,
              publication: publication ?? "",
            });
            setSearch(false);
            if (target !== collection) navigate(listUrl(target, true));
          }}
          waiting={waiting}
          defaultFeed={defaultFeed}
          changeFeed={changeFeed}
          showInbox={() => {
            setSearch(false);
            clear();
            close();
          }}
          automatic={automatic}
          setAutomatic={(value) => {
            setAutomatic(value);
            try {
              localStorage.setItem(
                "reading-box.load-more",
                value ? "auto" : "manual",
              );
            } catch {
              /* Available for this session. */
            }
          }}
        />
      )}
      {articleActions}
    </section>
  );
}
