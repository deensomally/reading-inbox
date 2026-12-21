// Portable preview. Only this entry point has a scenario switch. No provider,
// connection, timers for progress or persistent storage. The card, selection,
// waiting views, transitions, attribution and quote lookup are production code.
import "fake-indexeddb/auto";
import "../../src/reader-style";
import "./sampler.css";
import { createRoot } from "react-dom/client";
import { useState, useRef } from "react";
import { BookOpen, Menu, Search, Moon, Sun } from "lucide-react";
import { stories, type Story } from "./stories";
import { Library } from "../../src/data/store";
import {
  articleListItem,
  initialState,
  type Article,
} from "../../src/data/model";
import { FeedEntry } from "../../src/components/FeedEntry";
import { Dialog } from "../../src/components/Dialogs";
import {
  BatchButton,
  PrepareButton,
  PrepareMore,
  WaitingRoom,
  WaitPicker,
  type WaitChoice,
} from "../../src/components/EssenceBatch";
import { pending, type Batch, type BatchSize } from "../../shared/manual";
import type { BatchControl } from "../../src/data/manual-batch";

const library = new Library("fiction-only", true);
const extra: Story[] = [
  {
    title: "An atlas of the empty lots",
    publication: "City Paper",
    author: "Sam Noor",
    paragraphs: [
      "Researchers in Bellbridge retraced a century of building plans to discover why a few streets still have empty plots.",
    ],
  },
  {
    title: "When the harbour goes quiet",
    publication: "Field Record",
    author: "Malik Bell",
    paragraphs: [
      "The ferry stops at six. From that hour until the gulls begin to roost, you can hear the oars of boats on the far shore.",
    ],
  },
  {
    title: "The long route to school",
    publication: "Common Ground",
    author: "Tess Alder",
    paragraphs: [
      "A group of pupils mapped the shady side of every street. They had found a longer, cooler walk to school.",
    ],
  },
];
const samples = [...stories, ...extra];
const articles: Article[] = samples.map(
  ({ title, publication, author, paragraphs, excerpt }, i) => ({
    title,
    publication,
    author,
    id: "story" + i,
    library: "subscriptions",
    source: "rss",
    sourceKey: "fiction" + i,
    bodyHash: "edition" + i,
    received: new Date(Date.UTC(2026, 9, 18, 12 - i * 4)).toISOString(),
    coverage: excerpt ? "excerpt" : "complete",
    permissions: { display: true, copy: true, summarise: true, retain: true },
    blocks: paragraphs.map((text) => ({ kind: "paragraph", text })),
  }),
);
const states = articles.map(({ id }, i) => ({
  ...initialState(id),
  opened: i < 3,
}));
const newReadings = new Map([
  [
    3,
    "The last night train drew well-wishers from across the valley before a morning service replaces it next year.",
  ],
  [
    7,
    "Volunteers fixing old radios say the most difficult part can be finding the right diagram.",
  ],
  [
    10,
    "Researchers used a century of building plans to investigate why plots remain empty in Bellbridge.",
  ],
  [
    12,
    "By mapping the shade, pupils found a cooler route to school, even though it took them longer.",
  ],
]);
const steps = {
  queued: [0, 0],
  generating: [1, 1],
  checking: [2, 2],
  completed: [5, 4],
} as const;
type Step = keyof typeof steps;
const options = {
  simple: "Simple progress",
  breathe: "Breathing bubble",
  quotes: "Previous quotes",
};
function Preview() {
  const [dark, setDark] = useState(
    matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const [essences, setEssences] = useState(true);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState(false);
  const [menu, setMenu] = useState(false);
  const [source, setSource] = useState<Article>();
  const [choice, change] = useState<WaitChoice>("breathe");
  const waiting = { choice, change };
  const [stage, setStage] = useState<Step>("checking");
  const [batch, setBatch] = useState<Batch>();
  const [open, setOpen] = useState(false);
  const [reading, setReading] = useState(states);
  const pane = useRef<HTMLDivElement>(null);
  const header = useRef<HTMLElement>(null);
  const [away, hide] = useState(false);
  const last = useRef(0);
  function show(sample: WaitChoice, size: BatchSize = 5, phase: Step = stage) {
    const [processed, ready] = steps[phase];
    setBatch({
      id: "sample",
      requested: size,
      selected: 5,
      phase,
      processed,
      ready,
      skipped: processed - ready,
      cancelled: 0,
    });
    change(sample);
    setOpen(true);
  }
  const control: BatchControl = {
    status: {
      enabled: true,
      automaticPaused: true,
      remainingMs: 600000,
      batch,
    },
    busy: undefined,
    unconfirmed: undefined,
    running: pending(batch),
    open,
    setOpen,
    unavailable: false,
    check: async () => {},
    start: (_, n) => show(choice, n),
    cancel: () =>
      batch &&
      setBatch({
        ...batch,
        phase: "cancelled",
        cancelled: batch.selected - batch.processed,
      }),
  };
  function toggle() {
    const value = !dark;
    setDark(value);
    document.documentElement.style.colorScheme = value ? "dark" : "light";
  }
  function original(id: string) {
    setSource(articles.find((a) => a.id === id));
  }
  function top() {
    pane.current?.scrollTo(0, 0);
    hide(false);
  }
  return (
    <div className="subscriptions-app sampler">
      <div
        className="sampler-rail"
        role="region"
        aria-label="Fictional preview controls"
      >
        <span>1.0 · Fictional preview</span>
        <div>
          {Object.entries(options).map(([key, label]) => (
            <button key={key} onClick={() => show(key as WaitChoice)}>
              {label}
            </button>
          ))}
        </div>
        <button
          className="icon-btn"
          aria-label={dark ? "Light mode" : "Dark mode"}
          onClick={toggle}
        >
          {dark ? <Sun /> : <Moon />}
        </button>
      </div>
      <section
        className="feed-screen"
        style={
          {
            "--feed-inset": query ? "8rem" : "clamp(3.45rem,6vw,4.25rem)",
          } as React.CSSProperties
        }
        data-away={away ? "" : undefined}
      >
        <header
          ref={header}
          className="reading-bar"
          onFocus={() => hide(false)}
        >
          <div className="reading-bar-line">
            <button
              className="icon-btn"
              aria-label="Preview settings"
              onClick={() => setMenu(true)}
            >
              <Menu />
            </button>
            {control.running ? (
              <div className="active-batch">
                <BatchButton control={control} />
              </div>
            ) : (
              <h1>
                <BookOpen />
                Reading Box
              </h1>
            )}
            <button
              className="icon-btn"
              aria-label="Search the sample"
              onClick={() => {
                setQuery(!query);
                setSearch("");
                top();
              }}
            >
              <Search />
            </button>
          </div>
          {query && (
            <div className="reading-search">
              <input
                type="search"
                aria-label="Search"
                placeholder="Filter fictional headlines"
                value={search}
                onChange={(e) => {
                  top();
                  setSearch(e.target.value);
                }}
              />
            </div>
          )}
        </header>
        <div className="feed-tools">
          <div className="feed-modes" role="group" aria-label="Feed">
            <button
              aria-pressed={essences}
              onClick={() => {
                setEssences(true);
                top();
              }}
            >
              Essences
            </button>
            <button
              aria-pressed={!essences}
              onClick={() => {
                setEssences(false);
                top();
              }}
            >
              All articles
            </button>
            <PrepareButton control={control} start={(n) => show(choice, n)} />
          </div>
        </div>
        <div
          ref={pane}
          role="region"
          aria-label="Fictional inbox"
          tabIndex={0}
          className="list-scroll"
          onScroll={(e) => {
            const y = e.currentTarget.scrollTop;
            if (y < 4 || (!query && Math.abs(y - last.current) > 6))
              hide(y > 70 && y > last.current);
            last.current = y;
          }}
        >
          <div className="feed-column">
            <div
              onClick={(e) => {
                const link = (e.target as HTMLElement).closest("a");
                if (link) {
                  e.preventDefault();
                  original(link.id.slice(4));
                }
              }}
            >
              {articles.map((a, i) => {
                const text =
                  samples[i].essence ??
                  ([...newReadings.keys()]
                    .slice(0, batch?.ready ?? 0)
                    .includes(i)
                    ? newReadings.get(i)
                    : undefined);
                if (
                  (!text && essences) ||
                  !a.title.toLowerCase().includes(search.toLowerCase())
                )
                  return null;
                return (
                  <FeedEntry
                    key={a.id}
                    row={{ a: articleListItem(a), s: reading[i] }}
                    brief={false}
                    showLength={false}
                    collection="Inbox"
                    action={(_row, flag, value) =>
                      flag
                        ? setReading(
                            reading.map((s) =>
                              s.id === a.id ? { ...s, [flag]: value } : s,
                            ),
                          )
                        : original(a.id)
                    }
                    essence={
                      text
                        ? {
                            depth: "essence",
                            engine: "fictional",
                            revision: a.bodyHash,
                            coverage: samples[i].excerpt
                              ? "excerpt"
                              : "complete",
                            paragraphs: [text],
                            evidence: [[1]],
                          }
                        : undefined
                    }
                  />
                );
              })}
            </div>
            {essences && !search && (
              <PrepareMore
                control={control}
                start={(n) => show(choice, n)}
                empty={false}
              />
            )}
          </div>
        </div>
      </section>
      {open && (
        <WaitingRoom
          control={control}
          waiting={waiting}
          library={library}
          openOriginal={original}
        />
      )}
      {menu && (
        <Dialog title="Preview settings" onClose={() => setMenu(false)}>
          <p>
            These examples run offline. Choose a fixed point in a fictional
            batch to inspect the controls. Only the breathing and quote
            animations run with time.
          </p>
          <WaitPicker waiting={waiting} />
          <label className="reading-choice">
            Sample stage
            <select
              value={stage}
              onChange={(e) => setStage(e.target.value as Step)}
            >
              {Object.keys(steps).map((value) => (
                <option key={value} value={value}>
                  {value[0].toUpperCase() + value.slice(1)}
                </option>
              ))}
            </select>
          </label>
          <button
            className="primary"
            onClick={() => {
              setMenu(false);
              show(choice);
            }}
          >
            Show this example
          </button>
        </Dialog>
      )}
      {source && (
        <Dialog title={source.title} onClose={() => setSource(undefined)}>
          <p>
            {source.author} · {source.publication} ·{" "}
            {source.coverage === "complete"
              ? "Fictional original"
              : "Fictional excerpt"}
          </p>
          {source.blocks.map((b, i) => (
            <p className="sample-text" key={i}>
              {"text" in b && b.text}
            </p>
          ))}
          <button className="secondary" onClick={() => setSource(undefined)}>
            Back to reading
          </button>
        </Dialog>
      )}
    </div>
  );
}
await library.deliver(articles);
await library.states.bulkPut(states);
createRoot(document.getElementById("root")!).render(<Preview />);
