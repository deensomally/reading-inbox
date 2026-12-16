import {
  defaultDepths,
  isPreferences,
  mergeDepths,
  type ReadingPreferences,
} from "../shared/reading-preferences.ts";
import type { Depth } from "../shared/summary.ts";
import type { Catalog } from "./catalog.ts";
import { FeedError } from "./types.ts";

const key = (owner: string) => "reading-depths/" + owner;
const denied = () =>
  new FeedError(
    "depth_disabled",
    "Reading preferences changed. Return to Essence or Original.",
    409,
  );

export class ReadingPreferencesStore {
  private readonly catalog: Catalog;
  private readonly stops = new Map<string, AbortController>();
  constructor(catalog: Catalog) {
    this.catalog = catalog;
  }

  read(owner: string): ReadingPreferences {
    const row = this.catalog.db
      .prepare("SELECT value FROM settings WHERE name=?")
      .get(key(owner));
    if (!row) return defaultDepths;
    const saved = JSON.parse(String(row.value));
    if (!isPreferences(saved))
      throw new FeedError(
        "invalid_depths",
        "Check the saved reading preferences.",
        409,
      );
    return saved;
  }

  exchange(owner: string, incoming: unknown) {
    if (!isPreferences(incoming))
      throw new FeedError(
        "invalid_depths",
        "Choose valid reading depths.",
        400,
      );
    const { before, after } = this.catalog.transaction(() => {
      const before = this.read(owner),
        after = mergeDepths(before, incoming);
      if (before !== after)
        this.catalog.db
          .prepare("INSERT OR REPLACE INTO settings(name,value) VALUES(?,?)")
          .run(key(owner), JSON.stringify(after));
      return { before, after };
    });
    // Abort after commit. A rolled-back preference must never stop a reader.
    for (const depth of ["brief", "understanding"] as const) {
      if (before[depth] === after[depth]) continue;
      const id = owner + "/" + depth;
      this.stops.get(id)?.abort(denied());
      this.stops.delete(id);
    }
    return after;
  }

  check(owner: string, depth: Depth, expected?: number) {
    if (depth === "essence") return;
    const choice = this.read(owner)[depth];
    if (
      !choice.enabled ||
      (expected !== undefined && expected !== choice.clock)
    )
      throw denied();
    return choice.clock;
  }

  // A request belongs to one enabled interval. A quick off/on cycle
  // cannot revive a delayed answer from an earlier interval.
  guard(owner: string, depth: Depth) {
    if (depth === "essence") return { signal: undefined, check: () => {} };
    const clock = this.check(owner, depth);
    const id = owner + "/" + depth;
    let stop = this.stops.get(id);
    if (!stop) {
      stop = new AbortController();
      this.stops.set(id, stop);
    }
    return {
      signal: stop.signal,
      check: () => {
        this.check(owner, depth, clock);
      },
    };
  }
}
