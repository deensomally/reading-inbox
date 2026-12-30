import {
  betaEngine,
  qwenEngine,
  qwenEssenceEngine,
  summaryDepths,
  type DepthIntent,
} from "../shared/summary";
import { displayableSummary, readableEdition } from "../shared/edition";
import { depthEnabled, fullDepths } from "../shared/reading-preferences";
import { readerPath, readingRoute } from "./data/reader-path";
import {
  useEffect,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useFeedUpdates } from "./data/feed-updates";

import { useEssenceFilter, useDemoEssences } from "./data/inbox-essences";
import { publisherPassagesOnly } from "./data/verbatim";
import { useLiveQuery } from "dexie-react-hooks";
import {
  Archive,
  ArrowDownWideNarrow,
  ArrowLeft,
  BookOpen,
  BookOpenText,
  Bookmark,
  Check,
  CircleDot,
  Inbox,
  Info,
  Rss,
  LibraryBig,
  WifiOff,
} from "lucide-react";
import { Library, db, seedLibrary } from "./data/store";
import { collections, type Collection, type Stage } from "./data/model";
import {
  listUrl,
  navigate,
  readerUrl,
  route,
  useHash,
  type ListContext,
} from "./navigation";
import { Appearance } from "./components/Appearance";
import { Reader } from "./components/Reader";
import { Dialog } from "./components/Dialogs";
import { ArticleBody } from "./components/ArticleBody";

import { LibraryActions } from "./components/LibraryActions";
import { collect, LiveLibrary } from "./data/live-library";
import { connections, BrowserSession, type Pairing } from "./data/connection";
import { Subscriptions, useCollector } from "./components/Subscriptions";
import { LibraryContext } from "./data/library-context";
import {
  acrossLibrary,
  defaults,
  filtered,
  resultPage,
  orderedRows,
  pageSize,
  type Row,
  type SearchOptions,
} from "./data/search";
import { openingFeed } from "./data/manual-batch";
import { ReadingFeed } from "./components/ReadingFeed";
import type { PreparationTab } from "./data/reading-window";
import type { Feeds } from "./components/ReadingMenu";
import { captureList } from "./components/FeedPages";
import { InboxRow } from "./components/InboxRow";
import { AppUpdate } from "./components/AppUpdate";
import { PublicationGroup } from "./components/PublicationGroup";
import { InboxControls, SortOrder } from "./components/InboxControls";
// The narrow layout shows one pane at a time. Loading the hidden desktop
// preview would read an article body on every change of the first result.
const narrowLayout = window.matchMedia("(max-width: 51rem)");
function subscribeLayout(change: () => void) {
  narrowLayout.addEventListener("change", change);
  return () => narrowLayout.removeEventListener("change", change);
}
const icons = { Inbox, Unread: CircleDot, Saved: Bookmark, Archive };
const empty: Record<Collection, [string, string]> = {
  Inbox: ["Your inbox is clear", "Archived articles are available in Archive."],
  Unread: [
    "You’re all caught up",
    "Every article in your inbox has been opened.",
  ],
  Saved: [
    "No saved articles yet",
    "Use Save in the reading desk to keep an article here.",
  ],
  Archive: [
    "Your archive is empty",
    "Articles you archive stay available here.",
  ],
};
function About({ onClose }: { onClose: () => void }) {
  const requests = useLiveQuery(
    async () => (await db.meta.get("requests"))?.value ?? 0,
    [],
  );
  return (
    <Dialog title="About this demo" onClose={onClose}>
      <p>
        These articles, publications and publisher pages are fictional. The
        three summary depths use a deterministic mock on this device.
      </p>
      <p>
        Your library and reading progress stay in this browser. Opening a new
        summary depth requests it once. Revisiting it uses the local cache.
      </p>
      <div className="counter">
        <span>Mock summary requests</span>
        <strong>{requests ?? "…"}</strong>
      </div>
    </Dialog>
  );
}
export default function App() {
  const hash = useHash();
  let lastLive = false;
  try {
    lastLive = localStorage.getItem("reading-box.library") === "subscriptions";
  } catch {
    /* The demo also works with preferences disabled. */
  }
  return (
    <>
      <AppUpdate reading={!!route(hash).id} />
      {route(hash).live || (!hash && lastLive) ? (
        <LiveWorkspace hash={hash} />
      ) : (
        <Workspace hash={hash} library={db} />
      )}
    </>
  );
}
function LiveWorkspace({ hash }: { hash: string }) {
  const pairing = useLiveQuery(
    async () => (await connections.pairing.get("browser")) ?? null,
    [],
  );
  if (pairing === undefined) return <OpeningLibrary />;
  // Do not resolve a restored link using the unpaired store's defaults
  // while the paired library's live queries are still opening.
  return (
    <SubscriptionWorkspace
      key={pairing?.libraryId ?? "unpaired"}
      pairing={pairing}
      hash={hash}
    />
  );
}
function OpeningLibrary() {
  return (
    <main className="fallback" role="status">
      Opening your subscriptions…
    </main>
  );
}
function SubscriptionWorkspace({
  hash,
  pairing,
}: {
  hash: string;
  pairing: Pairing | null;
}) {
  const session = useMemo(
    () => (pairing ? new BrowserSession(pairing) : undefined),
    [pairing],
  );
  const library = useMemo(
    () => new LiveLibrary(pairing?.libraryId ?? "unpaired"),
    [pairing?.libraryId],
  );
  const collector = useCollector(library, session);
  const mode = useLiveQuery(async () => {
    const [mode, previous] = await library.summaryConfig.bulkGet([
      "reader",
      "active",
    ]);
    const engine = (mode ?? previous)?.engine;
    return engine ?? "standard";
  }, [library]);
  if (mode === undefined || !collector.depths.choices)
    return <OpeningLibrary />;
  return (
    <Workspace
      key={library.name}
      hash={hash}
      library={library}
      feeds={{
        collector,
        library,
        paired: !!pairing,
        personalBeta:
          mode === betaEngine ||
          mode === qwenEngine ||
          mode === qwenEssenceEngine,
        local: mode === qwenEngine || mode === qwenEssenceEngine,
      }}
    />
  );
}
function Workspace({
  hash,
  library,
  feeds,
}: {
  hash: string;
  library: Library;
  feeds?: Feeds;
}) {
  const live = !!feeds;
  const {
    collection,
    id,
    stage: requested,
    intent: requestedIntent,
    publisher,
    discussion,
  } = route(hash);
  // A browser may discard the reader tab on mobile. Keep its return context
  // in this history entry, scoped to the local library and outside the URL.
  const remembered: ListContext | undefined = history.state?.listContext;
  const context =
    remembered?.library === library.name && remembered.collection === collection
      ? remembered
      : undefined;
  const position = useRef(context?.position);
  const preparation = useRef<PreparationTab>({});
  const [defaultFeed, setDefaultFeed] = useState(openingFeed);
  const [filters, setFilters] = useState<Omit<SearchOptions, "text">>(() => {
    // A discarded tab can contain the old Essence-only list. Never restore
    // that hidden filter when the browser has switched to a single feed.
    if (context)
      return defaultFeed === "single"
        ? { ...context.options, essence: false }
        : context.options;
    return {
      ...defaults,
      essence:
        !!feeds?.paired && !publisherPassagesOnly && defaultFeed === "essences",
    };
  });
  const [text, setText] = useState(() => context?.options.text ?? "");
  const options = useMemo(() => ({ ...filters, text }), [filters, text]);
  const actionsButton = useRef<HTMLButtonElement>(null);
  const [actions, setActions] = useState(false);
  const [manage, setManage] = useState(false);
  const [limit, setLimit] = useState(() => context?.limit ?? pageSize);
  const [groupLimits, setGroupLimits] = useState<Map<string, number>>(
    () => context?.groupLimits ?? new Map(),
  );
  const [loaded, setLoaded] = useState(false);
  const [upgradeBlocked, setUpgradeBlocked] = useState(false);
  const [failure, setFailure] = useState("");
  const [showAbout, setAbout] = useState(false);
  const [offline, setOffline] = useState(!navigator.onLine);
  const [message, setMessage] = useState("");
  const noticeTimer = useRef<number>(undefined);
  const list = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const origin = useRef<string | undefined>(undefined);
  const previous = useRef<string | undefined>(id);
  useEffect(() => {
    const blocked = () => setUpgradeBlocked(true);
    library.on("blocked", blocked);
    (live ? library.prepareIndexes() : seedLibrary(library)).then(
      () => setLoaded(true),
      (e) =>
        setFailure(
          e instanceof Error ? e.message : "Local storage could not be opened.",
        ),
    );
    const online = () => setOffline(!navigator.onLine);
    window.addEventListener("online", online);
    window.addEventListener("offline", online);
    return () => {
      library.on.blocked.unsubscribe(blocked);
      window.removeEventListener("online", online);
      window.removeEventListener("offline", online);
      clearTimeout(noticeTimer.current);
    };
  }, [library, live]);
  const rawCatalog = useLiveQuery(
    async () =>
      loaded
        ? library.searchCatalog(live ? "subscriptions" : "demo")
        : undefined,
    [loaded, library, live],
  );
  const narrow = useSyncExternalStore(
    subscribeLayout,
    () => narrowLayout.matches,
  );
  const showFeed = !id || !narrow;
  const beside = live && !!id && !narrow;
  const single =
    !!feeds?.paired && defaultFeed === "single" && !publisherPassagesOnly;
  const mainInbox =
    collection === "Inbox" &&
    !acrossLibrary(options) &&
    !options.grouped &&
    options.sort === defaults.sort;
  const [indexed, setIndexed] = useState(false);
  const indexReady = useCallback(() => setIndexed(true), []);
  const offlineHere = offline && !feeds?.collector.onLaptop;
  const received = useEssenceFilter(
    library,
    feeds?.collector.session,
    rawCatalog,
    live && !publisherPassagesOnly && (!!options.essence || single),
    offlineHere || (single ? !feeds?.collector.opened : !showFeed),
    !!feeds?.personalBeta,
    single ? indexReady : undefined,
  );
  const { catalog, updates, opening, returnPlace, resume } = useFeedUpdates(
    received,
    single,
    mainInbox,
    !!offlineHere || indexed,
  );
  useEffect(() => {
    if (catalog?.needsIndex.size)
      void library
        .repairLegacyRows(catalog.needsIndex)
        .catch(() =>
          setFailure(
            "The local search index could not be updated. Reload to try again.",
          ),
        );
  }, [catalog, library]);
  const matches = useLiveQuery(
    async () =>
      loaded ? { text, terms: await library.matchingTerms(text) } : undefined,
    [loaded, library, text],
  );
  const chronological = useMemo(
    () => rawCatalog && orderedRows(rawCatalog, filters.sort, filters.grouped),
    [rawCatalog, filters.sort, filters.grouped],
  );
  const ranks = catalog?.liveRanks;
  const ordered = useMemo(
    () =>
      ranks && chronological
        ? [...chronological].sort(
            (a, b) => (ranks.get(a.a.id) ?? 2) - (ranks.get(b.a.id) ?? 2),
          )
        : chronological,
    [ranks, chronological],
  );
  const page = useMemo(
    () =>
      catalog && matches && ordered
        ? resultPage(
            catalog,
            collection,
            { ...filters, text: matches.text },
            matches.terms,
            limit,
            id,
            ordered,
            groupLimits,
          )
        : undefined,
    [catalog, matches, ordered, collection, filters, limit, id, groupLimits],
  );
  // Pin the first open group by name. A later delivery can add a
  // publication before it in the alphabet without changing the disclosure.
  if (
    filters.grouped &&
    !groupLimits.size &&
    page?.text === text &&
    page.groups.length
  )
    setGroupLimits(new Map([[page.groups[0].name, pageSize]]));
  function changeOptions({ text, ...patch }: Partial<SearchOptions>) {
    position.current = undefined;
    if (text !== undefined) setText(text);
    if (Object.keys(patch).length)
      setFilters((previous) => ({ ...previous, ...patch }));
    setLimit(pageSize);
    setGroupLimits((previous) => (previous.size ? new Map() : previous));
    if (list.current) {
      list.current.scrollTop = 0;
      list.current.parentElement?.removeAttribute("data-away");
    }
  }
  function clearOptions() {
    changeOptions(defaults);
    if (collection !== "Inbox" || id) navigate(listUrl("Inbox", live));
  }
  const visible = page?.rows ?? [];
  const demoPreviews = useDemoEssences(library, !live);
  const selected = id
    ? page?.selected?.a.id === id
      ? page.selected
      : visible.find((row) => row.a.id === id)
    : visible[0];
  const selectedId = id || (!live && !narrow) ? selected?.a.id : undefined;
  const article = useLiveQuery(
    () => (selectedId ? library.articles.get(selectedId) : undefined),
    [library, selectedId],
  );
  const current =
    selected && article?.id === selected.a.id
      ? { a: article, s: selected.s }
      : undefined;
  const adaptive = !!feeds?.personalBeta && !publisherPassagesOnly;
  const depths = feeds?.collector.depths.choices ?? fullDepths;
  const path = useMemo(
    () => article && readerPath(article, adaptive, publisherPassagesOnly),
    [article, adaptive],
  );
  // Accepted readings can predate today's recommended path. Only show
  // matching, still-permitted entries, including after an offline reload.
  const canReadCache =
    !!article?.library &&
    !publisherPassagesOnly &&
    article.permissions.summarise &&
    readableEdition(article);
  const priorReadings = useLiveQuery(async () => {
    if (!canReadCache || !path) return;
    const hidden = summaryDepths.filter((d) => !path.recommended.includes(d));
    const entries = hidden.length
      ? await library.summaries.where("articleId").equals(article.id).toArray()
      : [];
    return {
      article,
      depths: hidden.filter((d) =>
        entries.some((row) =>
          displayableSummary(
            row.summary,
            article.bodyHash,
            article.coverage,
            d,
            article.blocks.length,
          ),
        ),
      ),
    };
  }, [article, library, path, canReadCache]);
  const older =
    priorReadings?.article === article
      ? priorReadings?.depths.filter((d) => depthEnabled(depths, d))
      : undefined;
  const waitingForCache =
    requestedIntent === "cached" &&
    requested !== "original" &&
    canReadCache &&
    !path?.supported.includes(requested) &&
    !older;
  const { stage, intent } =
    current &&
    path &&
    !waitingForCache &&
    !(live && publisherPassagesOnly && path.supported.length)
      ? readingRoute(path, depths, requested, requestedIntent, older)
      : { stage: requested, intent: requestedIntent };
  useEffect(() => {
    if (id && !publisher && (stage !== requested || intent !== requestedIntent))
      navigate(
        readerUrl(collection, id, stage, live, intent),
        true,
        !!history.state?.fromList,
        history.state?.listContext,
      );
  }, [
    collection,
    id,
    stage,
    requested,
    live,
    intent,
    requestedIntent,
    publisher,
  ]);
  const ready = loaded && !!page;
  const rememberFeed = useCallback(() => {
    if (!list.current || location.hash !== hash || !live) return;
    const place = captureList(list.current, id);
    if (id) position.current = place;
    const saved: ListContext = {
      library: library.name,
      collection,
      options,
      limit,
      groupLimits,
      position: place,
    };
    try {
      history.replaceState({ ...history.state, listContext: saved }, "");
    } catch {
      /* The in-memory reading position still works on Back. */
    }
  }, [collection, groupLimits, hash, id, library.name, limit, live, options]);
  useEffect(() => {
    const pane = list.current;
    if (!live || !ready || !pane) return;
    // A discarded PWA may next open directly in a long filtered list.
    const write = () => rememberFeed();
    pane.addEventListener("scrollend", write);
    window.addEventListener("pagehide", write);
    const hide = () => {
      if (document.hidden) write();
    };
    document.addEventListener("visibilitychange", hide);
    return () => {
      pane.removeEventListener("scrollend", write);
      window.removeEventListener("pagehide", write);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [collection, beside, live, ready, rememberFeed]);
  useEffect(() => {
    const pane = list.current;
    if (live || !ready || id || !pane) return;
    const key = (live ? "feeds-list-" : "list-") + collection;
    const save = () => sessionStorage.setItem(key, String(pane.scrollTop));
    pane.addEventListener("scrollend", save);
    window.addEventListener("pagehide", save);
    return () => {
      pane.removeEventListener("scrollend", save);
      window.removeEventListener("pagehide", save);
    };
  }, [collection, id, live, ready]);
  useLayoutEffect(() => {
    if (!ready) return;
    if (live) {
      // In a split view the list stays mounted. On Back, return focus to
      // the last selection or a surviving neighbour (e.g. in Unread).
      if (previous.current && !id && !narrow && list.current) {
        const row = [previous.current, ...(position.current?.neighbours ?? [])]
          .map((key) => document.getElementById("row-" + key))
          .find(Boolean);
        (row ?? list.current).focus({ preventScroll: true });
      }
      previous.current = id;
      return;
    }
    if (ready && list.current && !id) {
      list.current.scrollTop =
        Number(
          sessionStorage.getItem((live ? "feeds-list-" : "list-") + collection),
        ) || 0;
      if (previous.current) {
        const target = document.getElementById(
          "row-" + (origin.current ?? previous.current),
        );
        (target ?? title.current)?.focus({ preventScroll: true });
      }
    }
    previous.current = id;
  }, [collection, id, ready, live, narrow]);
  const pageTitle =
    (id && selected ? selected.a.title : collection) + " · Reading Box";
  useEffect(() => {
    document.title = pageTitle;
  }, [pageTitle]);
  function notify(text: string) {
    setMessage(text);
    clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setMessage(""), 2700);
  }
  function open(articleId: string, s: Stage, intent?: DepthIntent) {
    if (articleId !== id) {
      origin.current = articleId;
      if (list.current && live) {
        // A quote may open outside an empty filtered feed, before any scroll
        // event. Save the list entry itself for an immediate reload on Back.
        rememberFeed();
        position.current = captureList(list.current, articleId);
      } else if (list.current)
        sessionStorage.setItem(
          (live ? "feeds-list-" : "list-") + collection,
          String(list.current.scrollTop),
        );
    }
    navigate(
      readerUrl(collection, articleId, s, live, intent),
      !!id,
      !id || !!history.state?.fromList,
      {
        library: library.name,
        collection,
        options,
        limit,
        groupLimits,
        position: position.current,
      },
    );
  }
  function back() {
    if (history.state?.fromList) history.back();
    else navigate(listUrl(collection, live), true);
  }
  function renderRow(row: Row) {
    return (
      <InboxRow
        key={row.a.id}
        row={row}
        essence={demoPreviews?.get(row.a.id)}
        selected={row.a.id === selected?.a.id}
        collection={collection}
        showLength={options.sort === "shortest" || options.sort === "longest"}
      />
    );
  }
  const layoutReady = ready && !failure;
  return (
    <LibraryContext.Provider value={library}>
      <div
        className={
          "app" + (id ? " reading" : "") + (live ? " subscriptions-app" : "")
        }
      >
        {!live && (
          <header className="masthead">
            <a className="brand" href={listUrl("Inbox", live)}>
              <span className="brand-mark">
                <BookOpenText />
              </span>
              Reading Box
            </a>
            {!publisher && (
              <nav className="collections" aria-label="Collections">
                {collections.map((c) => {
                  const Icon = icons[c];
                  return (
                    <a
                      key={c}
                      href={listUrl(c, live)}
                      onClick={(e) => {
                        if (
                          !e.ctrlKey &&
                          !e.metaKey &&
                          !e.shiftKey &&
                          !e.altKey
                        )
                          changeOptions(defaults);
                      }}
                      aria-current={collection === c ? "page" : undefined}
                    >
                      <Icon />
                      {c}
                    </a>
                  );
                })}
              </nav>
            )}
            <div className="edition">
              <Appearance />
              {offline && (
                <span className="offline">
                  <WifiOff /> Offline
                </span>
              )}
              {!publisher && (
                <a
                  className="plain library-switch"
                  href={listUrl("Inbox", !live)}
                  onClick={() => {
                    try {
                      localStorage.setItem(
                        "reading-box.library",
                        live ? "demo" : "subscriptions",
                      );
                    } catch {
                      /* Navigation still works. */
                    }
                  }}
                >
                  {live ? <BookOpen /> : <Rss />}
                  {live ? "Fictional demo" : "Subscriptions"}
                </a>
              )}
              {!live && (
                <button
                  className="demo-badge"
                  onClick={() => setAbout(true)}
                  aria-label="About the fictional demo"
                >
                  <span />
                  Fictional demo
                  <Info />
                </button>
              )}
            </div>
          </header>
        )}
        {!layoutReady ? (
          <main className="fallback" role="status">
            <BookOpen />
            <h1>{failure ? "Library unavailable" : "Opening your library…"}</h1>
            {!failure && upgradeBlocked && (
              <p>
                Close other Reading Box tabs and windows to finish updating your
                library. This window will continue automatically.
              </p>
            )}
            {failure && (
              <>
                <p>{failure}</p>
                <button className="secondary" onClick={() => location.reload()}>
                  Try again
                </button>
              </>
            )}
          </main>
        ) : publisher && current ? (
          <main className="publisher-page">
            <span className="section-label">
              Demo publisher {discussion ? "discussion" : "page"}
            </span>
            <h1>{current.a.title}</h1>
            <p className="byline">
              {current.a.publication} ·{" "}
              {current.a.author ?? "Publication edition"}
            </p>
            {discussion ? (
              <p>
                This is the fictional discussion destination for this article.
              </p>
            ) : (
              <>
                <ArticleBody a={current.a} />
                {current.a.discussion && (
                  <a href={current.a.discussion}>View original comments</a>
                )}
              </>
            )}
            <p>
              <a href="#/inbox">Return to Reading Box</a>
            </p>
          </main>
        ) : (
          <main
            className={beside ? "layout split" : "layout"}
            onKeyDown={(e) => {
              if (
                beside &&
                e.key === "Escape" &&
                !e.defaultPrevented &&
                !document.querySelector("dialog[open]") &&
                !(e.target as Element).closest(
                  ".reading-bar, input, textarea, select, [contenteditable]",
                )
              ) {
                e.preventDefault();
                back();
              }
            }}
            onClick={(e) => {
              if (
                e.ctrlKey ||
                e.metaKey ||
                e.shiftKey ||
                e.altKey ||
                e.defaultPrevented
              )
                return;
              const link =
                e.target instanceof Element
                  ? e.target.closest<HTMLAnchorElement>(
                      "a.row-link,a.quick-original",
                    )
                  : null;
              if (!link) return;
              const target = route(link.hash);
              if (target.id) {
                e.preventDefault();
                open(target.id, target.stage);
              }
            }}
          >
            {feeds && showFeed && catalog && ordered && matches && page && (
              <ReadingFeed
                key={collection}
                selected={id}
                updates={updates}
                returnPlace={returnPlace}
                resume={resume}
                opening={opening}
                feeds={feeds}
                defaultFeed={defaultFeed}
                changeFeed={(value) => {
                  setDefaultFeed(value);
                  changeOptions({ essence: value === "essences" });
                  try {
                    localStorage.setItem("reading-box.default-feed", value);
                  } catch {
                    /* Session only. */
                  }
                }}
                pane={list}
                preparation={preparation}
                blocked={actions || manage || beside}
                options={options}
                catalog={catalog}
                ordered={ordered}
                terms={matches.terms}
                page={page}
                change={changeOptions}
                rememberFeed={rememberFeed}
                clear={clearOptions}
                resize={(size, name) =>
                  name === undefined
                    ? setLimit(size)
                    : setGroupLimits((previous) =>
                        new Map(previous).set(name, size),
                      )
                }
                actions={() => setActions(true)}
                manage={() => setManage(true)}
                offline={offline}
                position={position.current}
                openOriginal={(article) => open(article, "original")}
              >
                {page.total === 0 &&
                  (!options.essence || !feeds.local || !catalog.rows.size) && (
                    <div className="empty">
                      <BookOpen />
                      <h2>
                        {filtered(options) && catalog.rows.size > 0
                          ? "No matching articles"
                          : collection === "Inbox"
                            ? "No articles in the inbox"
                            : empty[collection][0]}
                      </h2>
                      <p>
                        {filtered(options) && catalog.rows.size > 0
                          ? "Try another search or clear your filters."
                          : collection === "Inbox"
                            ? feeds.paired
                              ? "Add a publication in Subscriptions to collect its articles."
                              : "Connect to your Reading Box service to start reading."
                            : empty[collection][1]}
                      </p>
                      {filtered(options) && catalog.rows.size > 0 ? (
                        <button className="secondary" onClick={clearOptions}>
                          Reset to Inbox
                        </button>
                      ) : (
                        collection === "Inbox" && (
                          <button
                            className="secondary"
                            onClick={() => setManage(true)}
                          >
                            {feeds.paired
                              ? "Manage subscriptions"
                              : "Connect browser"}
                          </button>
                        )
                      )}
                    </div>
                  )}
              </ReadingFeed>
            )}
            {!live && (
              <section
                className="collection-panel"
                aria-label={collection + " articles"}
              >
                <header className="list-heading">
                  <div className="section-label">
                    <LibraryBig /> {live ? "Subscriptions" : "Your library"}
                  </div>
                  <div className="list-title">
                    <h1 tabIndex={-1} ref={title}>
                      {collection}
                    </h1>
                    <span
                      className="count"
                      role="status"
                      aria-label={
                        page?.text
                          ? page.total +
                            (page.total === 1
                              ? " match for "
                              : " matches for ") +
                            page.text
                          : (page?.total ?? 0) + " articles"
                      }
                    >
                      {page?.total ?? 0}
                    </span>
                    <button
                      ref={actionsButton}
                      className="plain library-actions-trigger"
                      disabled={!matches || text !== matches.text}
                      onClick={() => setActions(true)}
                    >
                      Library actions
                    </button>
                  </div>
                  <div className="list-meta">
                    <span>
                      {collection === "Inbox" && filtered(options)
                        ? "Across your library"
                        : collection === "Inbox"
                          ? (catalog?.inboxUnread ?? 0) + " unread"
                          : (page?.total ?? 0) +
                            " " +
                            (page?.total === 1 ? "article" : "articles")}
                    </span>
                    <div className="quick-sort">
                      <ArrowDownWideNarrow aria-hidden="true" />
                      <SortOrder sort={options.sort} change={changeOptions} />
                    </div>
                  </div>
                  {catalog && matches && (
                    <InboxControls
                      options={options}
                      change={changeOptions}
                      clear={clearOptions}
                      catalog={catalog}
                      terms={matches.terms}
                      collection={collection}
                      total={page?.total ?? 0}
                    />
                  )}
                </header>
                <div
                  className="list-scroll"
                  aria-busy={page?.text !== options.text}
                  ref={list}
                >
                  {options.grouped
                    ? page?.groups.map((group) => (
                        <PublicationGroup
                          key={group.name}
                          group={group}
                          resize={(size) =>
                            setGroupLimits((previous) =>
                              new Map(previous).set(group.name, size),
                            )
                          }
                        >
                          {group.rows.map(renderRow)}
                        </PublicationGroup>
                      ))
                    : visible.map(renderRow)}
                  {!options.grouped && (page?.total ?? 0) > visible.length && (
                    <button
                      className="secondary load-more"
                      onClick={() => setLimit((n) => n + pageSize)}
                    >
                      Show more articles
                    </button>
                  )}
                  {page?.total === 0 && (
                    <div className="empty">
                      <BookOpen />
                      <h2>
                        {filtered(options)
                          ? "No matching articles"
                          : live && collection === "Inbox"
                            ? "No articles in the inbox"
                            : empty[collection][0]}
                      </h2>
                      <p>
                        {filtered(options)
                          ? "Try another search or clear your filters."
                          : live && collection === "Inbox"
                            ? "Add a publication in Subscriptions to collect its articles."
                            : empty[collection][1]}
                      </p>
                    </div>
                  )}
                </div>
              </section>
            )}
            {(!live || id) &&
              (current && path && !waitingForCache ? (
                <Reader
                  key={current.a.id + "/" + (id ? stage : "preview")}
                  depths={depths}
                  path={path}
                  adaptive={adaptive}
                  older={older}
                  intent={intent}
                  liveSummary={feeds?.collector.summary}
                  sharedReadings={feeds?.collector.sharing}
                  checkOriginal={feeds?.collector.checkOriginal}
                  offline={offline}
                  a={current.a}
                  state={current.s}
                  stage={id ? stage : undefined}
                  onBack={back}
                  onStage={(s, choice) => open(current.a.id, s, choice)}
                  notify={notify}
                />
              ) : (
                <section className="desk empty-desk">
                  <BookOpen />
                  {selected ? (
                    <p role="status">Opening article…</p>
                  ) : id ? (
                    <>
                      <h2>Article unavailable</h2>
                      <button className="plain" onClick={back}>
                        <ArrowLeft /> Back to list
                      </button>
                    </>
                  ) : (
                    <>
                      <h2>Reading desk</h2>
                      <p>Articles from this collection open here.</p>
                    </>
                  )}
                </section>
              ))}
          </main>
        )}
        <div className={"toast" + (message ? " visible" : "")} role="status">
          {message && (
            <>
              <Check />
              {message}
            </>
          )}
        </div>
        {actions && catalog && matches && ordered && (
          <LibraryActions
            db={library}
            kind={live ? "subscriptions" : "demo"}
            collection={collection}
            options={options}
            catalog={catalog}
            terms={matches.terms}
            ordered={ordered}
            onClose={() => {
              setActions(false);
              requestAnimationFrame(() =>
                (
                  actionsButton.current ??
                  document.querySelector<HTMLButtonElement>(
                    ".reading-bar button",
                  )
                )?.focus(),
              );
            }}
            checkService={
              feeds?.collector.session
                ? async () => {
                    if (!navigator.onLine) return false;
                    try {
                      await collect(feeds.library, feeds.collector.session!);
                      return true;
                    } catch {
                      return false;
                    }
                  }
                : undefined
            }
          />
        )}
        {manage && feeds && (
          <Subscriptions
            library={feeds.library}
            collector={feeds.collector}
            paired={feeds.paired}
            onClose={() => setManage(false)}
            onOpen={(id) => open(id, "original")}
          />
        )}
        {showAbout && <About onClose={() => setAbout(false)} />}
      </div>
    </LibraryContext.Provider>
  );
}
