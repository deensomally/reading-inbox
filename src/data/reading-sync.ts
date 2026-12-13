import {
  batchSize,
  fieldKey,
  mergeReading,
  readingStages,
  type ReadingEdit,
  type ReadingPage,
  type ReadingUpdate,
  type ReadingValue,
} from "../../shared/reading-sync";
import type { BrowserSession } from "./connection";
import type { Library } from "./store";
import type { LiveLibrary } from "./live-library";
import type { ReadingState, Stage } from "./model";

export type Marker = { id: string; value: number; edit?: ReadingEdit };
export const pendingPrefix = "reading/pending/";
const cursorId = "reading/cursor";
const keyOf = (id: string, edit: ReadingValue) => id + "/" + fieldKey(edit);
const known = (key: string) => "reading/known/" + key;

// The existing metadata store participates in the same IndexedDB transaction
// as the user's change. One pending value per field coalesces scroll events.
async function record(
  db: Library,
  id: string,
  value: ReadingValue,
  at: number,
  seed = false,
) {
  if (!db.live) return;
  const key = keyOf(id, value);
  const old = await db.meta.get(known(key));
  if (seed && old) return;
  const edit: ReadingEdit = {
    ...value,
    at,
    clock: seed ? 0 : (old?.edit?.clock ?? 0) + 1,
    op: crypto.randomUUID(),
  };
  await db.meta.bulkPut([
    { id: known(key), value: old?.value ?? 0, edit },
    { id: pendingPrefix + key, value: 1, edit },
  ]);
}
type Group = "saved" | "archived" | "progress";
export function noteState(
  db: Library,
  s: ReadingState,
  field: Group,
  seed = false,
) {
  return record(
    db,
    s.id,
    field === "progress"
      ? {
          field,
          opened: s.opened,
          publisherOpened: !!s.publisherOpened,
          deepest: s.deepest,
          lastStage: s.lastStage,
        }
      : { field, value: s[field] },
    s.modified?.[field] ?? 0,
    seed,
  );
}
export function notePosition(
  db: Library,
  id: string,
  stage: Stage,
  top: number,
  at: number,
  revision: string,
  fraction?: number,
  seed = false,
) {
  return record(
    db,
    id,
    {
      field: "position",
      stage,
      top: Math.max(0, Math.min(1e9, top)),
      revision,
      fraction,
    },
    at,
    seed,
  );
}

// Only the original browser can introduce its pre-upgrade state. A new
// profile's empty defaults must never publish a library of "unsaved" edits.
async function bootstrap(db: LiveLibrary) {
  if (await db.meta.get(cursorId)) return;
  await db.transaction(
    "rw",
    db.meta,
    db.states,
    db.positions,
    db.articles,
    async () => {
      if (await db.meta.get(cursorId)) return;
      for (const s of await db.states.toArray()) {
        for (const field of ["saved", "archived"] as const)
          if (s[field] || s.modified?.[field])
            await noteState(db, s, field, true);
        if (s.opened || s.deepest || s.lastStage || s.publisherOpened)
          await noteState(db, s, "progress", true);
      }
      for (const p of await db.positions.toArray()) {
        const [id, stage] = p.id.split("/");
        if (!readingStages.includes(stage as Stage)) continue;
        const a = await db.articles.get(id);
        if (a)
          await notePosition(
            db,
            id,
            stage as Stage,
            p.top,
            p.changedAt ?? 0,
            p.revision ?? a.bodyHash,
            p.fraction,
            true,
          );
      }
      await db.meta.put({ id: cursorId, value: 0 });
    },
  );
}

async function apply(db: LiveLibrary, id: string, edit: ReadingEdit) {
  if (edit.field === "position") {
    const key = id + "/" + edit.stage;
    // Preserve exact per-device offsets. A received position is a resume
    // point for this edition, never a command to scroll a live reader.
    const local = await db.positions.get(key);
    await db.positions.put({
      ...(local ?? { id: key, top: 0 }),
      remote: {
        top: edit.top,
        fraction: edit.fraction,
        revision: edit.revision,
      },
    });
    return;
  }
  const state = await db.states.get(id);
  if (!state) return;
  if (edit.field === "progress") {
    state.opened = edit.opened;
    state.deepest = edit.deepest;
    state.lastStage = edit.lastStage;
    state.publisherOpened = edit.publisherOpened;
  } else {
    state[edit.field] = edit.value;
    if (edit.field === "archived") delete state.archiveOperation;
  }
  state.modified = { ...state.modified, [edit.field]: edit.at };
  await db.states.put(state);
}

async function send(db: LiveLibrary, client: Pick<BrowserSession, "request">) {
  const { cursor, updates, sent } = await db.transaction(
    "r",
    db.meta,
    db.articles,
    async () => {
      const cursor = (await db.meta.get(cursorId))!.value;
      const pending = await db.meta
        .where("id")
        .startsWith(pendingPrefix)
        .limit(batchSize)
        .toArray();
      const updates: ReadingUpdate[] = [];
      const sent = new Map<string, Marker>();
      const ids = pending.map(
        (p) => p.id.slice(pendingPrefix.length).split("/")[0],
      );
      const articles = await db.articles.bulkGet(ids);
      for (const [i, p] of pending.entries()) {
        const articleId = articles[i]?.sourceKey;
        if (articleId && p.edit) {
          updates.push({ articleId, edit: p.edit });
          sent.set(p.edit.op, p);
        }
      }
      return { cursor, updates, sent };
    },
  );
  const page = await client.request<ReadingPage>("reading", "POST", {
    cursor,
    updates,
  });
  return db.transaction(
    "rw",
    db.meta,
    db.states,
    db.articles,
    db.positions,
    async () => {
      if ((await db.meta.get(cursorId))?.value !== cursor) return false;
      let missing = false;
      for (const { articleId, edit, seq } of page.items) {
        let id = "rss-" + articleId;
        if (!(await db.states.get(id))) {
          // A portable restore may have kept an earlier browser row ID.
          const article = await db.articles
            .filter((a) => a.sourceKey === articleId)
            .first();
          if (!article) {
            missing = true;
            continue;
          }
          id = article.id;
        }
        const key = keyOf(id, edit);
        const prior = await db.meta.get(known(key));
        if (prior && prior.value >= seq) continue;
        const next = mergeReading(prior?.edit, edit);
        if (next !== prior?.edit) await apply(db, id, next);
        await db.meta.put({ id: known(key), value: seq, edit: next });
      }
      // The server echoes the winning value even on a conflict. Never remove
      // another edit made while this response was in flight.
      for (const [op, p] of sent) {
        if ((await db.meta.get(p.id))?.edit?.op === op)
          await db.meta.delete(p.id);
      }
      // A delivery may have arrived on the PC since this browser collected.
      // Defer its cursor until the matching article has been received.
      if (missing) return false;
      if (cursor !== page.cursor)
        await db.meta.put({ id: cursorId, value: page.cursor });
      return page.more || updates.length === batchSize;
    },
  );
}
export async function syncReadings(
  db: LiveLibrary,
  client: Pick<BrowserSession, "request">,
) {
  const run = async () => {
    await bootstrap(db);
    while (await send(db, client)) {
      /* Each page commits independently. */
    }
  };
  return navigator.locks
    ? navigator.locks.request(db.name + "/readings", run)
    : run();
}
