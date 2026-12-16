import { useEffect, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  defaultDepths,
  isPreferences,
  mergeDepths,
  setDepth,
  type OptionalDepth,
  type ReadingPreferences,
} from "../../shared/reading-preferences";
import type { BrowserSession } from "./connection";
import type { Library } from "./store";

const id = "preferences/depths";
type Client = Pick<BrowserSession, "request">;
export async function readDepths(db: Library) {
  const saved = await db.meta.get(id);
  const choices = saved?.depths ?? defaultDepths;
  if (!isPreferences(choices)) throw Error("Check your reading preferences.");
  return { choices, pending: !!saved?.value };
}

export async function changeDepth(
  db: Library,
  depth: OptionalDepth,
  enabled: boolean,
) {
  return db.transaction("rw", db.meta, async () => {
    const { choices } = await readDepths(db);
    const next = setDepth(choices, depth, enabled);
    if (choices !== next) await db.meta.put({ id, value: 1, depths: next });
  });
}

// Always exchange both clocks, including after an acknowledgement was lost.
// Re-read inside the transaction so edits in a second tab are never clobbered.
export async function syncDepths(db: Library, session: Client) {
  const { choices } = await readDepths(db);
  const response = await session.request<ReadingPreferences>(
    "reading-depths",
    "POST",
    choices,
  );
  if (!isPreferences(response))
    throw Error("Reading preferences are unavailable.");
  return db.transaction("rw", db.meta, async () => {
    const current = await readDepths(db);
    const next = mergeDepths(current.choices, response);
    // A slow reply can follow a newer acknowledgement in another tab.
    // Future exchanges still carry both clocks after a collector restore.
    const pending = current.pending && mergeDepths(response, next) !== response;
    if (next !== current.choices || current.pending !== pending)
      await db.meta.put({ id, value: Number(pending), depths: next });
    return { choices: next, pending };
  });
}

export function useReadingDepths(db: Library, session?: BrowserSession) {
  const state = useLiveQuery(() => readDepths(db), [db]);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!session || !state) return;
    let busy = false;
    async function update() {
      if (busy || document.hidden) return;
      busy = true;
      try {
        await syncDepths(db, session!);
      } catch {
        /* The durable local edit stays pending until an exchange succeeds. */
      } finally {
        busy = false;
      }
    }
    void update();
    const timer = setInterval(update, state.pending ? 4000 : 12000);
    document.addEventListener("visibilitychange", update);
    window.addEventListener("online", update);
    window.addEventListener("focus", update);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("online", update);
      window.removeEventListener("focus", update);
    };
  }, [db, session, state]);
  return {
    ...state,
    error,
    change(depth: OptionalDepth, enabled: boolean) {
      setError(false);
      void changeDepth(db, depth, enabled).catch(() => setError(true));
    },
  };
}
