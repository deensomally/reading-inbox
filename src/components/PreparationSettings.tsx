import { useCallback, useEffect, useId, useState, useRef } from "react";
import { Pause, Play, RefreshCw } from "lucide-react";
import {
  exclusions,
  type PreparationOptions,
  type PreparationStatus,
} from "../../shared/preparation";
import { ServiceError, type BrowserSession } from "../data/connection";
import { Dialog } from "./Dialogs";

function duration(ms: number) {
  const seconds = Math.ceil(ms / 1000),
    m = Math.floor(seconds / 60);
  return m
    ? m + " min" + (seconds % 60 ? " " + (seconds % 60) + " s" : "")
    : seconds + " s";
}
function Totals({ counts }: { counts: Record<string, number> }) {
  return (
    <dl className="prep-counts">
      {Object.entries(counts).map(([label, n]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{n.toLocaleString()}</dd>
        </div>
      ))}
    </dl>
  );
}
function Hours({
  hours,
  update,
}: {
  hours: NonNullable<PreparationOptions["hours"]>;
  update: (o: Partial<PreparationOptions>) => void;
}) {
  return (
    <div className="prep-hours">
      {(["start", "end"] as const).map((key, i) => (
        <label key={key}>
          {i ? "Until" : "From"}{" "}
          <select
            value={hours[key]}
            onChange={(e) =>
              update({ hours: { ...hours, [key]: Number(e.target.value) } })
            }
          >
            {Array.from({ length: 24 }, (_, hour) => (
              <option key={hour} value={hour}>
                {String(hour).padStart(2, "0")}:00
              </option>
            ))}
          </select>
        </label>
      ))}
    </div>
  );
}
function Amount({
  label,
  value,
  max,
  set,
}: {
  label: string;
  value: number;
  max: number;
  set: (value: number) => void;
}) {
  const id = useId();
  return (
    <label htmlFor={id} className="prep-amount">
      {label}
      <input
        type="number"
        id={id}
        inputMode="numeric"
        required
        min={1}
        max={max}
        value={Number.isFinite(value) ? value : ""}
        onChange={(e) => set(e.target.valueAsNumber)}
      />
    </label>
  );
}
export function PreparationSettings({
  session,
  close,
}: {
  session: BrowserSession;
  close: () => void;
}) {
  const [stats, setStats] = useState<PreparationStatus>();
  const [edit, setEdit] = useState<PreparationOptions>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const request = useRef(0);
  const load = useCallback(async () => {
    const ticket = ++request.current;
    try {
      const data = await session.request<PreparationStatus>("preparation");
      if (request.current === ticket) setStats(data);
    } catch {
      if (request.current !== ticket) return;
      setMessage(
        "Connect to an updated local Qwen service to see preparation on this installation.",
      );
    }
  }, [session]);
  useEffect(() => {
    void load();
  }, [load]);
  const save = async (options: PreparationOptions) => {
    setBusy(true);
    request.current++;
    try {
      await session.request("preparation", "POST", {
        options,
        expected: stats!.options,
      });
      setEdit(undefined);
      setMessage("Preparation settings saved.");
      window.dispatchEvent(new Event("preparationchange"));
      await load();
    } catch (e) {
      if (e instanceof ServiceError && e.code === "preparation_changed") {
        setEdit(undefined);
        await load();
      }
      setMessage(
        e instanceof Error ? e.message : "Could not update preparation.",
      );
    } finally {
      setBusy(false);
    }
  };
  const o = edit ?? stats?.options;
  const update = (patch: Partial<PreparationOptions>) => {
    setEdit({ ...o!, ...patch });
    setMessage("");
  };
  const home = stats?.role === "home";
  return (
    <Dialog title="Essence preparation" onClose={close} className="prep-dialog">
      {!stats && !message && <p role="status">Counting permitted editions…</p>}
      {stats && o && (
        <>
          <div className="prep-head">
            <div>
              <strong>{stats.accepted.toLocaleString()}</strong> of{" "}
              {stats.total.toLocaleString()} articles have an Essence
            </div>
            <button
              className="icon-btn"
              aria-label="Refresh availability"
              disabled={busy || !!edit}
              onClick={() => {
                setMessage("");
                void load();
              }}
            >
              <RefreshCw />
            </button>
          </div>
          <Totals
            counts={{
              "Retained text": stats.readable,
              "Eligible for Essence": stats.eligible,
              "Eligible without Essence": stats.eligibleMissing,
              Queued: stats.queued,
              "In progress": stats.processing,
              "Failed or withheld": stats.failed,
            }}
          />
          {stats.total > stats.eligible && (
            <details className="exclusions">
              <summary>
                Why {(stats.total - stats.eligible).toLocaleString()} are
                ineligible
              </summary>
              <Totals
                counts={Object.fromEntries(
                  Object.entries(exclusions).map(([k, label]) => [
                    label,
                    stats.excluded[k as keyof typeof exclusions],
                  ]),
                )}
              />
            </details>
          )}
          {!home ? (
            <p>
              These counts are for this laptop. It prepares readings on demand
              only. Open Remote Reading Box to manage automatic preparation at
              home.
            </p>
          ) : (
            <>
              <section className="prep-time">
                <h3>Background time today</h3>
                <p>
                  {duration(stats.spentMs)} used · {duration(stats.remainingMs)}{" "}
                  left
                </p>
                <progress
                  aria-label="Daily processing allowance used"
                  max={stats.options.minutes * 60000}
                  value={stats.spentMs}
                />
                <p>
                  Resets at 00:00 UTC.{" "}
                  {stats.queued > 0 &&
                    (stats.estimatedMs === undefined
                      ? "An estimate appears after five timed source reviews."
                      : "About " +
                        duration(stats.estimatedMs) +
                        " of active work in the queue, before retries.")}
                </p>
                {!stats.enabled && (
                  <p>
                    Local generation is off. Enable it in AI settings to start.
                  </p>
                )}
                {stats.options.paused && (
                  <p>
                    Background preparation paused. Manual batches and requested
                    readings still work when local AI is on.
                  </p>
                )}
                {stats.options.history && !stats.inWindow && (
                  <p>Outside the scheduled hours for older articles.</p>
                )}
                <button
                  type="button"
                  className="secondary"
                  disabled={busy || !!edit}
                  onClick={() =>
                    void save({
                      ...stats.options,
                      paused: !stats.options.paused,
                    })
                  }
                >
                  {stats.options.paused ? (
                    <>
                      <Play />
                      Resume preparation
                    </>
                  ) : (
                    <>
                      <Pause />
                      Pause preparation
                    </>
                  )}
                </button>
              </section>
              <form
                className="prep-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void save(o);
                }}
              >
                <fieldset disabled={busy}>
                  <legend>Prepare at home</legend>
                  <label>
                    <input
                      type="checkbox"
                      checked={o.fresh}
                      onChange={(e) => update({ fresh: e.target.checked })}
                    />
                    Automatically prepare new articles and revisions
                  </label>
                  <p>
                    The first batch from a new or reactivated subscription
                    counts as older articles.
                  </p>
                  <label>
                    <input
                      type="checkbox"
                      checked={o.history}
                      onChange={(e) => update({ history: e.target.checked })}
                    />
                    Prepare older articles as I read
                  </label>
                  {o.history && (
                    <>
                      <p>
                        Only unread articles in your current results. Saved
                        Essences count towards the buffer. Unused requests
                        expire after 15 minutes.
                      </p>
                      <Amount
                        label="Initial buffer"
                        max={100}
                        value={o.initial}
                        set={(initial) => update({ initial })}
                      />
                      <Amount
                        label="Next batch"
                        max={50}
                        value={o.batch}
                        set={(batch) => update({ batch })}
                      />
                      <label>
                        <input
                          type="checkbox"
                          checked={!!o.hours}
                          onChange={(e) =>
                            update({
                              hours: e.target.checked
                                ? { start: 8, end: 22 }
                                : null,
                            })
                          }
                        />
                        Limit older articles to home PC hours
                      </label>
                      {o.hours && <Hours hours={o.hours} update={update} />}
                    </>
                  )}
                  <Amount
                    label="Daily minutes"
                    max={240}
                    value={o.minutes}
                    set={(minutes) => update({ minutes })}
                  />
                  <p>
                    Readings you open come first. Use Prepare more Essences at
                    the end of the Essences feed for one manual batch, even when
                    automatic work is paused. Manual batches, automatic
                    generation and checks share this daily allowance, including
                    failed attempts.
                  </p>
                  {edit && (
                    <div className="feed-actions">
                      <button
                        type="button"
                        className="plain"
                        disabled={busy}
                        onClick={() => setEdit(undefined)}
                      >
                        Cancel edits
                      </button>
                      <button type="submit" disabled={busy} className="primary">
                        Save preparation
                      </button>
                    </div>
                  )}
                </fieldset>
              </form>
            </>
          )}
        </>
      )}
      {message && <p role="status">{message}</p>}
    </Dialog>
  );
}
