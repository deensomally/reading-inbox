import { useReadingDepths, syncDepths } from "../data/reading-preferences";
import type { DepthIntent } from "../../shared/summary";
import { SummarySettings } from "./SummarySettings";
import { publisherPassagesOnly } from "../data/verbatim";
import { liveStageSummary } from "../data/live-summaries";
import type { Article, SummaryStage } from "../data/model";
import { ContentRecovery } from "./ContentRecovery";
import { PortableSubscriptions } from "./PortableSubscriptions";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { ExternalLink, Rss } from "lucide-react";
import { Dialog } from "./Dialogs";
import {
  pendingPrefix,
  syncReadings,
  waitingPrefix,
} from "../data/reading-sync";
import { BrowserSession, pairBrowser, ServiceError } from "../data/connection";
import {
  collect,
  LiveLibrary,
  type HybridStatus,
  type ChangeRequest,
} from "../data/live-library";
import { debianReview } from "../../shared/reviewed-article";
import type { OriginalCheck } from "../../shared/original";
export function useCollector(library: LiveLibrary, session?: BrowserSession) {
  const depths = useReadingDepths(library, session);
  const [status, setStatus] = useState(""),
    [busy, setBusy] = useState(false),
    [needsCode, setNeedsCode] = useState(false);
  const [opened, setOpened] = useState(false);
  const [feedback, setFeedback] = useState("");
  const sharing = useLiveQuery(
    async () =>
      (await library.summaryConfig.get("reading-sync"))?.engine === "enabled",
    [library],
  );
  const hybrid = useLiveQuery(
    async () =>
      JSON.parse(
        (await library.summaryConfig.get("hybrid"))?.engine ?? "null",
      ) as HybridStatus | null,
    [library],
  );
  const onLaptop = hybrid?.role === "laptop" && location.protocol === "http:";
  const pendingReading = useLiveQuery(
    async () =>
      sharing &&
      !!(await library.meta.where("id").startsWith(pendingPrefix).first()),
    [library, sharing],
  );
  const waitingForArticle = useLiveQuery(
    async () =>
      sharing &&
      !!(await library.meta.where("id").startsWith(waitingPrefix).first()),
    [library, sharing],
  );
  const [readingIssue, setReadingIssue] = useState(false);
  const [reconnect, setReconnect] = useState(0);
  const active = useRef<Promise<void> | undefined>(undefined);
  const sync = useCallback(() => {
    if (!session) return Promise.resolve();
    if (active.current) return active.current;
    setBusy(true);
    const work = collect(library, session)
      .then((message) => {
        setStatus("");
        setReconnect(0);
        setReadingIssue(false);
        if (message) setFeedback(message);
        setNeedsCode(false);
      })
      .catch((e: unknown) => {
        setReconnect((count) =>
          e instanceof ServiceError && e.code === "offline"
            ? Math.min(count + 1, 6)
            : 0,
        );
        setStatus(
          e instanceof Error
            ? e.message
            : "The feed service could not be reached.",
        );
        setNeedsCode(e instanceof ServiceError && e.status === 401);
      })
      .finally(() => {
        setBusy(false);
        setOpened(true);
        active.current = undefined;
      });
    active.current = work;
    return work;
  }, [library, session]);
  // A cached inbox can open before the sign-in process has bound localhost.
  // Reuse normal sync and its single-flight guard. Do not replay AI requests.
  useEffect(() => {
    if (!reconnect || reconnect > 5 || location.protocol !== "http:") return;
    const retry = window.setTimeout(
      () => {
        if (!document.hidden) void sync();
      },
      1000 * 2 ** (reconnect - 1),
    );
    return () => clearTimeout(retry);
  }, [reconnect, sync]);
  useEffect(() => {
    if (!session) return;
    const resume = () => {
      if (document.visibilityState === "visible") void sync();
    };
    resume();
    // Browsers may throttle hidden tabs. Keep one low-frequency delivery
    // check while open and always catch up immediately on return.
    const timer = window.setInterval(() => {
      if (!needsCode && (navigator.onLine || onLaptop)) void sync();
    }, 60000);
    window.addEventListener("online", resume);
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", resume);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [session, sync, needsCode, onLaptop]);
  // A small metadata-only exchange can run between delivery checks.
  useEffect(() => {
    if (!sharing || !session || needsCode) return;
    let running = false,
      alive = true;
    const poll = async () => {
      if (
        running ||
        active.current ||
        document.visibilityState !== "visible" ||
        (!navigator.onLine && !onLaptop)
      )
        return;
      running = true;
      try {
        await syncReadings(library, session);
        if (alive) setReadingIssue(false);
      } catch (e) {
        if (alive) {
          setReadingIssue(true);
          if (e instanceof ServiceError && e.status === 401) setNeedsCode(true);
        }
      } finally {
        running = false;
      }
    };
    const timer = window.setInterval(poll, pendingReading ? 1500 : 12000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [library, session, sharing, pendingReading, needsCode, onLaptop]);
  // A collection already in progress may have read its snapshot before the change.
  const syncAfterChanges = useCallback(async () => {
    if (active.current) await active.current;
    await sync();
  }, [sync]);
  const checkOriginal = useCallback(
    async (id: string) => {
      if (!session) return;
      const confirmed = await session.request<OriginalCheck>(
        "articles/" + encodeURIComponent(id) + "/original",
        "POST",
      );
      await syncAfterChanges();
      return confirmed;
    },
    [session, syncAfterChanges],
  );
  async function queue(
    action: ChangeRequest["action"],
    value: string,
    archive = false,
  ) {
    await library.outbox.add({
      action,
      value,
      ...(action === "unsubscribe" && {
        removal: { operation: crypto.randomUUID(), archive },
      }),
    });
    await syncAfterChanges();
  }
  const summary = useCallback(
    async (
      a: Article,
      stage: SummaryStage,
      offline: boolean,
      intent?: DepthIntent,
      openedAt?: number,
    ) => {
      if (!session)
        return Promise.reject(
          Error("Pair this browser to read live summaries."),
        );
      if (a.needsInferenceCheck && !offline) {
        try {
          await checkOriginal(a.sourceKey);
        } catch (error) {
          // A remote collector may be unreachable while the device is
          // online. Only use the same retained, permitted offline cache.
          if (error instanceof ServiceError && error.status === 0)
            return liveStageSummary(
              library,
              session,
              a,
              stage,
              true,
              intent,
              openedAt,
            );
          throw error;
        }
      }
      try {
        return await liveStageSummary(
          library,
          session,
          a,
          stage,
          offline && (!onLaptop || !!a.needsInferenceCheck),
          intent,
          openedAt,
        );
      } catch (error) {
        // A poll can publish a new edition between delivery and opening a depth.
        // Deliver it first. Reader will request again with the new revision and grants.
        if (error instanceof ServiceError && error.code === "depth_disabled")
          await syncDepths(library, session).catch(() => {});
        if (error instanceof ServiceError && error.code === "edition_changed")
          await syncAfterChanges();
        throw error;
      }
    },
    [library, session, checkOriginal, syncAfterChanges, onLaptop],
  );
  return {
    depths,
    opened,
    sharing,
    hybrid,
    onLaptop,
    pendingReading,
    waitingForArticle,
    readingIssue,
    summary,
    session,
    sync,
    syncAfterChanges,
    queue,
    checkOriginal,
    status,
    busy,
    needsCode,
    feedback,
  };
}
export type Collector = ReturnType<typeof useCollector>;
function localTime(time: number) {
  return new Date(time).toLocaleString(undefined, {
    dateStyle: "short",
    timeStyle: "short",
  });
}
export function Subscriptions({
  library,
  collector,
  paired,
  onClose,
  onOpen,
}: {
  library: LiveLibrary;
  collector: Collector;
  paired: boolean;
  onClose: () => void;
  onOpen: (id: string) => void;
}) {
  const [code, setCode] = useState(""),
    [url, setUrl] = useState(""),
    [error, setError] = useState(""),
    [working, setWorking] = useState(false);
  const [removing, setRemoving] = useState<string>();
  const [archive, setArchive] = useState(false);
  const [changing, setChanging] = useState(false);
  const subscriptions =
    useLiveQuery(() => library.subscriptions.toArray(), [library]) ?? [];
  const pending = useLiveQuery(() => library.outbox.toArray(), [library]) ?? [];
  const verified = useLiveQuery(async () => {
    const candidates = await library.articleList
      .filter((a) => a.title === debianReview.title)
      .primaryKeys();
    const articles = await library.articles.bulkGet(candidates);
    return articles.find(
      (a) =>
        a?.reviewedDebian && a.permissions.display && a.coverage === "complete",
    );
  }, [library]);
  async function work(fn: () => Promise<void>) {
    setError("");
    setWorking(true);
    try {
      await fn();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not save this change.",
      );
    } finally {
      setWorking(false);
    }
  }
  const connect = !paired || collector.needsCode || changing;
  return (
    <Dialog title="Subscriptions" onClose={onClose}>
      {connect ? (
        <form
          className="feed-form"
          onSubmit={(e) => {
            e.preventDefault();
            void work(async () => {
              await pairBrowser(code);
              setCode("");
              setChanging(false);
            });
          }}
        >
          <p>
            On{" "}
            {location.protocol === "https:" ? "your home PC" : "this computer"},
            run{" "}
            <code>
              {location.protocol === "https:"
                ? "npm.cmd run feeds -- pair-laptop"
                : "npm.cmd run feeds -- pair"}
            </code>{" "}
            in the Reading Box folder. Enter the private code within five
            minutes. Other paired browsers stay connected.
          </p>
          <label htmlFor="pair-code">One-time pairing code</label>
          <input
            id="pair-code"
            type="password"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            required
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          <button className="primary" disabled={working}>
            Connect browser
          </button>
        </form>
      ) : (
        <>
          <form
            className="feed-form"
            onSubmit={(e) => {
              e.preventDefault();
              const v = url.trim();
              if (v)
                void work(async () => {
                  await collector.queue("subscribe", v);
                  setUrl("");
                });
            }}
          >
            <label htmlFor="feed-url">Feed or publication URL</label>
            <input
              id="feed-url"
              inputMode="url"
              spellCheck={false}
              autoComplete="off"
              placeholder="https://publication.example/feed"
              value={url}
              required
              maxLength={4096}
              onChange={(e) => setUrl(e.target.value)}
            />
            <button className="primary" disabled={working}>
              Add subscription
            </button>
          </form>
          {!subscriptions.some(
            (f) => f.url === debianReview.feed && f.active,
          ) &&
            !pending.some((op) => op.value === debianReview.feed) && (
              <button
                className="text-action feed-example"
                disabled={working}
                onClick={() =>
                  void work(() =>
                    collector.queue("subscribe", debianReview.feed),
                  )
                }
              >
                <Rss /> Try Bits from Debian
              </button>
            )}
          {verified && (
            <button
              className="text-action feed-example"
              onClick={() => {
                onClose();
                onOpen(verified.id);
              }}
            >
              Open reviewed Debian article <ExternalLink />
            </button>
          )}
          {collector.session && (
            <PortableSubscriptions
              session={collector.session}
              sync={collector.syncAfterChanges}
            />
          )}
          <div className="feed-list">
            {subscriptions
              .filter((f) => f.active)
              .map((f) => (
                <section key={f.id} className="feed-row">
                  <h3>{f.title}</h3>
                  <p className="feed-address">{f.url}</p>
                  <p>
                    {f.lastSuccess
                      ? "Last collected " + localTime(f.lastSuccess)
                      : "Awaiting first collection"}
                    {f.paused ? " · Paused" : ""}
                  </p>
                  {f.error && (
                    <p className="notice">
                      {f.error}
                      {f.retryAfter
                        ? " Try after " + localTime(f.retryAfter) + "."
                        : ""}
                    </p>
                  )}
                  {f.possibleGapSince && (
                    <p>
                      Collection may have a gap since{" "}
                      {localTime(f.possibleGapSince)}.
                    </p>
                  )}
                  {removing === f.id ? (
                    <div>
                      <p>
                        Removing a publication stops future deliveries in
                        Reading Box. Your subscription with the publisher is
                        unaffected.
                      </p>
                      <label className="group-filter">
                        <input
                          type="checkbox"
                          checked={archive}
                          onChange={(e) => setArchive(e.target.checked)}
                        />
                        Archive existing articles from this publication
                      </label>
                      <p>Articles, saved readings and your place are kept.</p>
                      <button
                        className="secondary"
                        onClick={() => {
                          setRemoving(undefined);
                          void work(() =>
                            collector.queue("unsubscribe", f.id, archive),
                          );
                        }}
                      >
                        Confirm removal
                      </button>{" "}
                      <button
                        className="plain"
                        onClick={() => setRemoving(undefined)}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <div className="feed-actions">
                      <button
                        className="plain"
                        disabled={
                          working ||
                          pending.some((o) => o.value === f.id && !o.error)
                        }
                        onClick={() =>
                          void work(() => collector.queue("refresh", f.id))
                        }
                      >
                        Refresh
                      </button>
                      <button
                        className="plain"
                        disabled={
                          working ||
                          pending.some(
                            (o) =>
                              o.action === "unsubscribe" &&
                              o.value === f.id &&
                              !o.error,
                          )
                        }
                        onClick={() => {
                          setArchive(false);
                          setRemoving(f.id);
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  )}
                </section>
              ))}
          </div>
          {pending.map((op) => (
            <div className="feed-row" key={op.seq}>
              <strong>
                {op.error ? "Needs attention" : "Pending"} ·{" "}
                {op.action === "subscribe"
                  ? "Add"
                  : op.action === "unsubscribe"
                    ? "Remove"
                    : "Refresh"}
              </strong>
              <p>
                {subscriptions.find((f) => f.id === op.value)?.title ??
                  op.value}
              </p>
              {op.error && (
                <>
                  <p>{op.error}</p>
                  <button
                    className="plain"
                    onClick={() =>
                      void work(async () => {
                        await library.outbox.update(op.seq!, {
                          error: undefined,
                        });
                        await collector.sync();
                      })
                    }
                  >
                    Retry change
                  </button>
                </>
              )}
              {op.error && (
                <button
                  className="plain"
                  onClick={() => void library.outbox.delete(op.seq!)}
                >
                  Dismiss change
                </button>
              )}
            </div>
          ))}
        </>
      )}
      <p role="status">
        {error ||
          collector.status ||
          (working || collector.busy
            ? "Checking the feed service…"
            : collector.feedback)}
      </p>
      {paired && !connect && collector.session && (
        <>
          {collector.hybrid && (
            <div className="discussion">
              <strong>
                {collector.onLaptop
                  ? "Local Reading Box · Laptop"
                  : location.protocol === "https:"
                    ? "Remote Reading Box · Home PC"
                    : "Local Reading Box · Home PC"}
              </strong>
              <p role="status">
                {!collector.hybrid.paired
                  ? "Laptop service not linked."
                  : collector.hybrid.issue ||
                    (collector.hybrid.syncing
                      ? "Sync in progress…"
                      : collector.hybrid.updated
                        ? "Last library exchange · " +
                          localTime(collector.hybrid.updated)
                        : "Waiting for the first library exchange.")}
              </p>
              {collector.onLaptop && (
                <>
                  <p>
                    {collector.hybrid.pending} pending library changes. Feed
                    refresh and local generation are on demand.
                  </p>
                  <button
                    className="secondary"
                    disabled={working || !collector.hybrid.paired}
                    onClick={() =>
                      void work(async () => {
                        await collector.syncAfterChanges();
                        await collector.session!.request("sync", "POST");
                        await collector.syncAfterChanges();
                      })
                    }
                  >
                    Sync with home
                  </button>
                </>
              )}
              {!!collector.hybrid.alternates && (
                <p>
                  {collector.hybrid.alternates} different offline readings
                  retained separately. The home copy is shown.
                </p>
              )}
            </div>
          )}
          {collector.sharing && (
            <details className="discussion">
              <summary>Private devices</summary>
              <p role="status">
                {collector.readingIssue ||
                collector.status ||
                (!navigator.onLine && !collector.onLaptop)
                  ? "Waiting to reconnect. Changes stay on this device until its service is available."
                  : collector.pendingReading
                    ? "Reading changes waiting to sync."
                    : collector.waitingForArticle
                      ? "Some changes are stored on this device until the collector rediscovers the matching articles."
                      : collector.onLaptop
                        ? "Reading changes saved on this laptop."
                        : "Reading changes synced with your home PC."}
              </p>
              <p>
                Saved, Archive, reading depth and positions are shared.
                Appearance and offline files stay on this device. Choose Check
                for deliveries to sync now.
              </p>
              <p>
                Browser ID · <code>{collector.session.pairing.deviceId}</code>
              </p>
            </details>
          )}
          {publisherPassagesOnly ? (
            <p>Reading mode · Publisher passages and Original</p>
          ) : (
            <SummarySettings
              laptop={collector.onLaptop}
              session={collector.session}
              library={library}
            />
          )}
          {!collector.onLaptop && (
            <ContentRecovery
              library={library}
              session={collector.session}
              sync={collector.sync}
            />
          )}
        </>
      )}
      {paired && (
        <div className="feed-actions">
          <button
            className="secondary"
            disabled={collector.busy}
            onClick={() => void collector.sync()}
          >
            Check for deliveries
          </button>
          {!connect && (
            <button className="plain" onClick={() => setChanging(true)}>
              Change pairing
            </button>
          )}
          {changing && (
            <button className="plain" onClick={() => setChanging(false)}>
              Cancel
            </button>
          )}
        </div>
      )}
    </Dialog>
  );
}
