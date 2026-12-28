import { WaitPicker, type useWaiting } from "./EssenceBatch";
import type { DefaultFeed } from "../data/manual-batch";
import { optionalDepths } from "../../shared/reading-preferences";
import { useState } from "react";
import {
  Archive,
  Bookmark,
  BookOpen,
  CircleDot,
  FolderOpen,
  Inbox,
  LibraryBig,
  ListChecks,
  RefreshCw,
  Rss,
  Settings,
  TextQuote,
} from "lucide-react";
import { Dialog } from "./Dialogs";
import { Appearance } from "./Appearance";
import { SummarySettings } from "./SummarySettings";
import { PreparationSettings } from "./PreparationSettings";
import type { Collector } from "./Subscriptions";
import type { LiveLibrary } from "../data/live-library";
import { collections, type Collection } from "../data/model";
import type { SearchCatalog } from "../data/search";
import { publisherPassagesOnly } from "../data/verbatim";
import { listUrl } from "../navigation";

export type Feeds = {
  collector: Collector;
  library: LiveLibrary;
  paired: boolean;
  personalBeta: boolean;
  local: boolean;
};
const icons = { Inbox, Unread: CircleDot, Saved: Bookmark, Archive };
export function ReadingMenu({
  feeds,
  catalog,
  collection,
  close,
  select,
  manage,
  actions,
  automatic,
  waiting,
  defaultFeed,
  changeFeed,
  showInbox,
  setAutomatic,
}: {
  feeds: Feeds;
  catalog: SearchCatalog;
  collection: Collection;
  close: () => void;
  select: (collection: Collection, publication?: string) => void;
  manage: () => void;
  actions: () => void;
  waiting: ReturnType<typeof useWaiting>;
  defaultFeed: DefaultFeed;
  changeFeed: (value: DefaultFeed) => void;
  showInbox: () => void;
  automatic: boolean;
  setAutomatic: (value: boolean) => void;
}) {
  const [panel, setPanel] = useState<
    "menu" | "settings" | "sync" | "publications" | "ai" | "preparation"
  >("menu");
  const { collector: c, paired, library, local } = feeds;
  const atHome =
    paired && c.hybrid?.role === "home" && location.protocol === "http:";
  const counts = {
    Inbox: catalog.status.unarchived.size,
    Unread: catalog.inboxUnread,
    Saved: catalog.status.saved.size,
    Archive: catalog.status.archived.size,
  };
  if (panel === "preparation" && c.session)
    return (
      <PreparationSettings
        session={c.session}
        close={close}
        oneFeedActive={defaultFeed === "single" && automatic}
        onOneFeed={
          atHome && local && !publisherPassagesOnly
            ? () => {
                changeFeed("single");
                setAutomatic(true);
                showInbox();
              }
            : undefined
        }
      />
    );
  if (panel === "ai" && c.session)
    return (
      <Dialog key={panel} title="AI settings" onClose={close}>
        <SummarySettings
          expanded
          session={c.session}
          library={library}
          laptop={c.onLaptop}
        />
      </Dialog>
    );
  if (panel === "settings")
    return (
      <Dialog key={panel} title="Application settings" onClose={close}>
        {paired && !publisherPassagesOnly && (
          <>
            <label className="reading-choice">
              <span>Default feed</span>
              <select
                value={defaultFeed}
                onChange={(e) => changeFeed(e.target.value as DefaultFeed)}
              >
                <option value="essences">Essences</option>
                <option value="all">All articles</option>
                {(atHome || defaultFeed === "single") && (
                  <option value="single">One feed</option>
                )}
              </select>
            </label>
            {defaultFeed === "single" && (
              <p>
                Every headline in one list, with an Essence when available.
                Change automatic preparation separately in the menu.
              </p>
            )}
            {local && <WaitPicker waiting={waiting} />}
          </>
        )}
        {paired && c.depths.choices && !publisherPassagesOnly && (
          <fieldset className="depth-settings">
            <legend>Reading depths</legend>
            <p>
              Choose the summaries you can open alongside Essence and Original.
            </p>
            {optionalDepths.map((depth) => {
              const name = depth === "brief" ? "Brief" : "Understanding";
              return (
                <label key={depth}>
                  <span>
                    <strong>Enable {name}</strong>
                    <small id={"about-" + depth}>
                      {depth === "brief"
                        ? "A short account of the main points and why they matter."
                        : "A closer look at the argument, evidence and caveats. This can take longer."}
                    </small>
                  </span>
                  <input
                    type="checkbox"
                    aria-label={"Enable " + name}
                    aria-describedby={"about-" + depth}
                    checked={c.depths.choices![depth].enabled}
                    onChange={(e) => c.depths.change(depth, e.target.checked)}
                  />
                </label>
              );
            })}
            <p role="status">
              {c.depths.error
                ? "Couldn’t save the change. Try again."
                : c.depths.pending
                  ? "Saved here. Waiting to sync."
                  : "Shared with your paired readers. AI activation and Essence preparation are separate."}
            </p>
          </fieldset>
        )}
        <label className="group-filter">
          <input
            type="checkbox"
            checked={automatic}
            onChange={(e) => setAutomatic(e.target.checked)}
          />
          Load more articles as I scroll
        </label>
        <p>
          Swipe right to save or left to archive. Hold a headline or choose its
          date for actions, including Read Original. With a keyboard use Tab or
          Shift + F10. Press Ctrl + Z or ⌘ + Z while Undo is visible.
        </p>
        <a
          className="plain library-switch"
          href={listUrl("Inbox")}
          onClick={() => {
            try {
              localStorage.setItem("reading-box.library", "demo");
            } catch {
              /* The link still works. */
            }
          }}
        >
          <BookOpen />
          Fictional demo
        </a>
      </Dialog>
    );
  if (panel === "sync")
    return (
      <Dialog key={panel} title="Synchronisation" onClose={close}>
        <p role="status">
          {!paired || c.needsCode
            ? "Connect this browser to share your library."
            : c.status || c.readingIssue || (!navigator.onLine && !c.onLaptop)
              ? "Waiting to reconnect. Your changes stay on this device."
              : c.busy
                ? "Checking for deliveries…"
                : c.pendingReading || c.depths.pending
                  ? "Reading changes waiting to sync."
                  : c.waitingForArticle
                    ? "Waiting for matching articles."
                    : c.sharing
                      ? "Reading changes are up to date."
                      : "Reading state is local to this browser."}
        </p>
        {c.hybrid && (
          <p>
            {c.onLaptop ? "Laptop" : "Home PC"} ·{" "}
            {c.hybrid.issue ||
              (!c.hybrid.paired
                ? "Laptop service not linked."
                : c.hybrid.syncing
                  ? "Sync in progress…"
                  : c.hybrid.updated
                    ? "Last library exchange " +
                      new Date(c.hybrid.updated).toLocaleString()
                    : "Waiting for the first exchange.")}
          </p>
        )}
        {c.onLaptop && (
          <p>
            {c.hybrid?.pending} library changes pending. Use Manage
            subscriptions to sync with home.
          </p>
        )}
        <div className="drawer-items">
          {paired && (
            <button disabled={c.busy} onClick={() => void c.sync()}>
              <RefreshCw />
              Check for deliveries
            </button>
          )}
          <button onClick={manage}>
            <Rss />
            {paired ? "Manage subscriptions" : "Connect browser"}
          </button>
        </div>
      </Dialog>
    );
  if (panel === "publications")
    return (
      <Dialog key={panel} title="Publications" onClose={close}>
        <div className="drawer-items publications">
          {[...catalog.publications]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([name, ids]) => (
              <button key={name} onClick={() => select("Inbox", name)}>
                {name}
                <small>{ids.size.toLocaleString()}</small>
              </button>
            ))}
        </div>
        {!catalog.publications.size && (
          <p>Publications appear here when you collect articles.</p>
        )}
      </Dialog>
    );
  return (
    <Dialog
      key={panel}
      title="Reading Box"
      className="reading-menu"
      onClose={close}
    >
      <nav aria-label="Collections" className="drawer-items">
        {collections.map((item) => {
          const Icon = icons[item];
          return (
            <a
              key={item}
              href={listUrl(item, true)}
              aria-label={item}
              aria-current={collection === item ? "page" : undefined}
              onClick={(e) => {
                if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                select(item);
              }}
            >
              <Icon />
              {item}
              <small>{counts[item].toLocaleString()}</small>
            </a>
          );
        })}
        <button onClick={() => setPanel("publications")}>
          <LibraryBig />
          Publications
        </button>
      </nav>
      <div className="drawer-items">
        <button onClick={manage}>
          <Rss />
          {paired ? "Manage subscriptions" : "Connect browser"}
        </button>
        <button onClick={actions}>
          <FolderOpen />
          Library actions
        </button>
        <button onClick={() => setPanel("sync")}>
          <RefreshCw />
          Synchronisation{" "}
          <small>
            {!navigator.onLine
              ? "Offline"
              : c.status || c.readingIssue
                ? "Check"
                : c.pendingReading || c.depths.pending
                  ? "Pending"
                  : ""}
          </small>
        </button>
      </div>
      <div className="drawer-items">
        <Appearance />
        {paired && !publisherPassagesOnly && (
          <button onClick={() => setPanel("ai")}>
            <TextQuote />
            AI settings
          </button>
        )}
        {local && !publisherPassagesOnly && (
          <button onClick={() => setPanel("preparation")}>
            <ListChecks />
            Essence preparation
          </button>
        )}
        <button onClick={() => setPanel("settings")}>
          <Settings />
          Application settings
        </button>
      </div>
    </Dialog>
  );
}
