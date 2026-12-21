import { useEffect, useState, useSyncExternalStore } from "react";
import { ArrowRight, ArrowUpRight, Pause, Play, Plus } from "lucide-react";
import { useLiveQuery } from "dexie-react-hooks";
import { batchSizes, type Batch, type BatchSize } from "../../shared/manual";
import type { BatchControl } from "../data/manual-batch";
import {
  previousPassages,
  type PreviousPassage,
} from "../data/previous-passages";
import type { Library } from "../data/store";
import { Dialog } from "./Dialogs";

const waitLabels = {
  simple: "Simple progress",
  breathe: "Breathing bubble",
  quotes: "Previous quotes",
};
export type WaitChoice = keyof typeof waitLabels;
export function useWaiting() {
  const [choice, setChoice] = useState<WaitChoice>(() => {
    try {
      const value = localStorage.getItem("reading-box.wait");
      if (value === "simple" || value === "quotes") return value;
    } catch {
      /* Keep using the session choice. */
    }
    return "breathe";
  });
  return {
    choice,
    change(value: WaitChoice) {
      setChoice(value);
      try {
        localStorage.setItem("reading-box.wait", value);
      } catch {
        /* Session only. */
      }
    },
  };
}
type Waiting = ReturnType<typeof useWaiting>;
export function WaitPicker({ waiting }: { waiting: Waiting }) {
  return (
    <label className="reading-choice">
      <span>Waiting experience</span>
      <select
        value={waiting.choice}
        onChange={(e) => waiting.change(e.target.value as WaitChoice)}
      >
        {Object.entries(waitLabels).map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
function observeMotion(change: () => void) {
  const preference = matchMedia("(prefers-reduced-motion: reduce)");
  preference.addEventListener("change", change);
  return () => preference.removeEventListener("change", change);
}
function BreathingBubble() {
  return (
    <div
      className="breath"
      role="img"
      aria-label="Breathe in for five and a half seconds, then out for five and a half seconds."
    >
      <div className="breath-orb" />
      <span aria-hidden="true" className="inhale">
        Breathe in
      </span>
      <span aria-hidden="true" className="exhale">
        Breathe out
      </span>
      <span aria-hidden="true" className="still">
        Breathe gently
      </span>
    </div>
  );
}

function Passages({
  library,
  openOriginal,
}: {
  library: Library;
  openOriginal: (id: string) => void;
}) {
  const quotes = useLiveQuery(() => previousPassages(library), [library]);
  const reduce = useSyncExternalStore(observeMotion, reduced);
  const [playing, setPlaying] = useState<boolean>();
  const [index, setIndex] = useState(0);
  const count = quotes?.length ?? 0;
  const play = playing ?? !reduce;
  useEffect(() => {
    if (!play || count < 2) return;
    const timer = setTimeout(() => setIndex((i) => i + 1), 20000);
    return () => clearTimeout(timer);
  }, [play, count, index]);
  const quote: PreviousPassage | undefined = quotes?.[index % count];
  if (!quote) return null;
  return (
    <div className="past-passage">
      <figure key={quote.id + quote.revision}>
        <blockquote>{quote.text}</blockquote>
        <figcaption>
          <span>
            {quote.author && quote.author + " · "}
            {quote.publication}
          </span>
          <button type="button" onClick={() => openOriginal(quote.id)}>
            {quote.title} <ArrowUpRight aria-hidden="true" />
          </button>
          {quote.coverage === "unverified" && (
            <small>Completeness unverified</small>
          )}
        </figcaption>
      </figure>
      {count > 1 && (
        <div className="passage-steps">
          <button className="plain" onClick={() => setPlaying(!play)}>
            {play ? (
              <>
                <Pause /> Pause quotes
              </>
            ) : (
              <>
                <Play /> Play quotes
              </>
            )}
          </button>
          <button className="plain" onClick={() => setIndex((i) => i + 1)}>
            Next quote <ArrowRight />
          </button>
        </div>
      )}
    </div>
  );
}

const phases = {
  queued: "Queued at home",
  generating: "Generating Essence",
  checking: "Checking against the source",
  completed: "Preparation complete",
  cancelled: "Preparation cancelled",
};
function Progress({
  batch: b,
  connected,
}: {
  batch: Batch;
  connected: boolean;
}) {
  if (!b.selected)
    return (
      <p role="status">
        No eligible articles remain in these results. {b.requested} requested,
        none started. Try another publication or switch to All articles.
      </p>
    );
  return (
    <div className="batch-progress">
      <div className="batch-phase" role="status">
        <strong>{connected ? phases[b.phase] : "Last known progress"}</strong>
        <span>
          {b.processed} of {b.selected} processed
        </span>
      </div>
      <progress
        aria-label="Articles processed"
        max={b.selected}
        value={b.processed}
      />
      <div className="batch-numbers" aria-live="polite">
        <span>{b.requested} requested</span>
        <span>{b.ready} ready</span>
        <span>{b.skipped} skipped or withheld</span>
        {b.cancelled > 0 && <span>{b.cancelled} cancelled</span>}
      </div>
      {b.selected < b.requested && (
        <p>
          Only {b.selected} eligible{" "}
          {b.selected === 1 ? "article was" : "articles were"} available.
        </p>
      )}
    </div>
  );
}

export function WaitingRoom({
  control,
  waiting,
  library,
  openOriginal,
}: {
  control: BatchControl;
  waiting: Waiting;
  library: Library;
  openOriginal: (id: string) => void;
}) {
  const { status, busy, unavailable, running } = control;
  const b = status?.batch;
  const active =
    !unavailable && !busy && running && status?.enabled && !!status.remainingMs;
  const close = () => control.setOpen(false);
  return (
    <Dialog
      title="Essence preparation"
      onClose={close}
      className="waiting-room"
    >
      {active && waiting.choice === "breathe" && <BreathingBubble />}
      {active && waiting.choice === "quotes" && (
        <Passages
          library={library}
          openOriginal={(id) => {
            close();
            openOriginal(id);
          }}
        />
      )}
      {busy === "finding" ? (
        <p role="status">Finding eligible articles in your results…</p>
      ) : (
        <>
          {unavailable ? (
            <p role="status">
              Home PC unavailable. Reconnect to check progress. No new work will
              be sent automatically.
            </p>
          ) : !status?.enabled ? (
            <p role="status">
              Preparation is paused. Enable local generation in AI settings on
              your home PC.
            </p>
          ) : (
            status.remainingMs === 0 && (
              <p role="status">
                Today’s home processing allowance is used up. It resets at 00:00
                UTC.
              </p>
            )
          )}
          {control.unconfirmed === "start" &&
            status?.enabled &&
            status.remainingMs > 0 && (
              <p role="status">
                No new batch confirmed. Go back to reading and try again when
                ready.
              </p>
            )}
          {control.unconfirmed === "cancel" && (
            <p role="status">
              Cancellation not confirmed. Home still reports work in progress.
              You can cancel again.
            </p>
          )}
          {b &&
            control.unconfirmed !== "start" &&
            (b.selected > 0 ||
              (!unavailable && status?.enabled && status.remainingMs > 0)) && (
              <Progress batch={b} connected={!unavailable} />
            )}
          {status?.unmatched && (
            <p>Some articles may still need to sync with home.</p>
          )}
          {busy === "cancelling" && (
            <p role="status">Cancelling remaining work…</p>
          )}
        </>
      )}
      <div className="batch-links">
        <button className="primary" onClick={close}>
          Back to reading <ArrowRight />
        </button>
        {unavailable && (
          <button className="secondary" onClick={() => void control.check()}>
            Check connection
          </button>
        )}
        {running && !unavailable && (
          <button className="plain" disabled={!!busy} onClick={control.cancel}>
            Cancel remaining work
          </button>
        )}
      </div>
      <WaitPicker waiting={waiting} />
    </Dialog>
  );
}

export function BatchButton({ control }: { control: BatchControl }) {
  const b = control.status?.batch;
  return (
    <button
      className="batch-indicator"
      onClick={() => control.setOpen(true)}
      aria-label="View preparation progress"
    >
      {control.unavailable ? (
        "Check home"
      ) : b && control.running ? (
        <>
          <span>Essences</span>
          <progress
            aria-label="Batch progress"
            max={b.selected}
            value={b.processed}
          />
          {b.processed}/{b.selected}
        </>
      ) : (
        "Finding…"
      )}
    </button>
  );
}

type PrepareProps = {
  control: BatchControl;
  start: (size: BatchSize) => void;
};

export function PrepareButton({ control, start }: PrepareProps) {
  const [choosing, setChoosing] = useState(false);
  const progress = !!(control.running || control.busy);
  function viewProgress() {
    setChoosing(false);
    control.setOpen(true);
  }
  return (
    <>
      <button
        className="prepare-button"
        aria-haspopup="dialog"
        aria-label={progress ? "View preparation progress" : "Prepare Essences"}
        onClick={progress ? viewProgress : () => setChoosing(true)}
      >
        {!progress && <Plus aria-hidden="true" />}
        {progress ? "Progress" : "Prepare"}
      </button>
      {choosing && (
        <Dialog title="Prepare Essences" onClose={() => setChoosing(false)}>
          <PrepareMore
            empty={false}
            control={control}
            onProgress={viewProgress}
            start={(size) => {
              setChoosing(false);
              start(size);
            }}
          />
        </Dialog>
      )}
    </>
  );
}

export function PrepareMore({
  control,
  start,
  empty,
  onProgress = () => control.setOpen(true),
}: PrepareProps & {
  empty: boolean;
  onProgress?: () => void;
}) {
  const [size, setSize] = useState<BatchSize>(5);
  const { status, busy, unavailable, running } = control;
  const b = status?.batch;
  return (
    <section
      className={"prepare-more" + (empty ? " no-essences" : "")}
      aria-label="Prepare more"
    >
      {empty && (
        <>
          <h2>No Essences here yet</h2>
          <p>
            Prepared readings will appear here as they pass source checks. You
            can always read the headlines in All articles.
          </p>
        </>
      )}
      {running || busy ? (
        <button className="secondary" onClick={onProgress}>
          View preparation progress
        </button>
      ) : (
        <>
          <div className="batch-start">
            <button className="primary" onClick={() => start(size)}>
              Prepare more Essences
            </button>
            <label>
              <span className="sr-only">Batch size</span>
              <select
                value={size}
                onChange={(e) => setSize(Number(e.target.value) as BatchSize)}
              >
                {batchSizes.map((n) => (
                  <option key={n} value={n}>
                    {n} articles
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p>Each article is checked. Some may be withheld.</p>
          {b && b.selected > 0 && (
            <button className="plain batch-last" onClick={onProgress}>
              Last batch · {b.ready} ready
            </button>
          )}
        </>
      )}
      {unavailable ? (
        <p role="status">
          Home PC unavailable. Reconnect to check preparation.
        </p>
      ) : (
        status &&
        (!status.enabled ? (
          <p>Local generation is paused at home.</p>
        ) : !status.remainingMs ? (
          <p>Home processing time is used up until 00:00 UTC.</p>
        ) : (
          status.automaticPaused && (
            <p>
              Automatic preparation is paused. Manual batches use the same daily
              allowance.
            </p>
          )
        ))
      )}
    </section>
  );
}
