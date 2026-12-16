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

export type Marker = {
  depths?: import("../../shared/reading-preferences").ReadingPreferences;
  id: string;
  value: number;
  anchor?: string;
  edit?: ReadingEdit;
};
export const pendingPrefix = "reading/pending/";
export const waitingPrefix = "reading/waiting/";
const knownPrefix = "reading/known/";
const cursorId = "reading/cursor";
const keyOf = (id: string, edit: ReadingValue) => id + "/" + fieldKey(edit);
const known = (key: string) => knownPrefix + key;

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
  await db.meta.delete(waitingPrefix + key);
  await db.meta.bulkPut([
    { id: known(key), value: old?.value ?? 0, edit },
    { id: pendingPrefix + key, value: 1, edit },
  ]);
}

// Called under the delivery transaction, after matching a portable ID. An
// earlier acknowledgement belongs to the old collector UUID only. Reuse the
// original operations (including explicit false flags), never blank defaults.
export async function readingDelivered(
  db: Library,
  id: string,
  remapped: boolean,
) {
  const prefix = remapped ? knownPrefix : waitingPrefix;
  const markers = await db.meta
    .where("id")
    .startsWith(prefix + id + "/")
    .toArray();
  for (const marker of markers) {
    const key = marker.id.slice(prefix.length);
    if (!marker.edit) continue;
    if (remapped) await db.meta.put({ ...marker, value: 0 });
    await db.meta.put({ id: pendingPrefix + key, value: 1, edit: marker.edit });
    await db.meta.delete(waitingPrefix + key);
  }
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
  const { checkpoint, updates, sent } = await db.transaction(
    "r",
    db.meta,
    db.articles,
    async () => {
      const checkpoint = (await db.meta.get(cursorId))!;
      const pending = await db.meta
        .where("id")
        .startsWith(pendingPrefix)
        .limit(batchSize)
        .toArray();
      const updates: ReadingUpdate[] = [];
      const sent = new Map<
        string,
        { marker: Marker; id: string; articleId: string }
      >();
      const ids = pending.map(
        (p) => p.id.slice(pendingPrefix.length).split("/")[0],
      );
      const articles = await db.articles.bulkGet(ids);
      for (const [i, p] of pending.entries()) {
        const articleId = articles[i]?.sourceKey;
        if (articleId && p.edit) {
          updates.push({ articleId, edit: p.edit });
          sent.set(p.edit.op, { marker: p, id: ids[i], articleId });
        }
      }
      return { checkpoint, updates, sent };
    },
  );
  // Upgrade a pre-anchor checkpoint by replaying the compact fields once.
  const legacy = checkpoint.value > 0 && !checkpoint.anchor;
  const page = await client.request<ReadingPage>("reading", "POST", {
    cursor: legacy ? 0 : checkpoint.value,
    anchor: checkpoint.anchor,
    updates,
  });
  if (page.cursor > 0 && !page.anchor)
    throw Error("Update the feed service to resume reading sync.");
  return db.transaction(
    "rw",
    db.meta,
    db.states,
    db.articles,
    db.positions,
    async () => {
      const current = await db.meta.get(cursorId);
      if (
        current?.value !== checkpoint.value ||
        current.anchor !== checkpoint.anchor
      )
        return false;
      const reset = page.reset || legacy;
      if (reset) {
        // Invalidate sequence comparisons, including fields on later pages.
        // Keep local state, queued operations, offsets and archive Undo intact.
        await db.meta.where("id").startsWith(knownPrefix).modify({ value: 0 });
      }
      let missing = false;
      const observed: Marker[] = [];
      for (const { articleId, edit, seq } of page.items) {
        let id = "rss-" + articleId;
        if ((await db.articles.get(id))?.sourceKey !== articleId) {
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
        // A clock acknowledged by the discarded history cannot override
        // the restored stream. Local edits still awaiting a decision can.
        const replacedHistory =
          prior?.value === 0 &&
          prior.edit?.op !== edit.op &&
          !(await db.meta.get(pendingPrefix + key));
        const next = mergeReading(
          replacedHistory && edit.field !== "progress"
            ? undefined
            : prior?.edit,
          edit,
        );
        if (next !== prior?.edit) await apply(db, id, next);
        // An older service copy must not un-read an article. Return any
        // additional opening/depth facts retained on this reader.
        if (
          replacedHistory &&
          next.field === "progress" &&
          edit.field === "progress" &&
          (next.deepest !== edit.deepest ||
            next.opened !== edit.opened ||
            next.publisherOpened !== edit.publisherOpened)
        ) {
          await db.meta.put({ id: pendingPrefix + key, value: 1, edit: next });
        }
        observed.push({ id: known(key), value: seq, edit: next });
      }
      // An echo may be ahead of this pull page. A missing article may
      // prevent the page from committing at all. Neither can advance a field
      // marker past the checkpoint whose history we can actually verify.
      const committed = missing ? (reset ? 0 : checkpoint.value) : page.cursor;
      for (const marker of observed)
        if (marker.value > committed) marker.value = 0;
      await db.meta.bulkPut(observed);
      const acknowledged = new Set(page.acknowledged);
      for (const [op, { marker, id, articleId }] of sent) {
        // Delivery can remap an article, or the user can edit it again,
        // between sending this operation and receiving its response.
        if (
          (await db.meta.get(marker.id))?.edit?.op !== op ||
          (await db.articles.get(id))?.sourceKey !== articleId
        )
          continue;
        if (!acknowledged.has(op)) {
          // Keep unmatched operations durable, outside the active batch.
          await db.meta.put({
            ...marker,
            id: waitingPrefix + marker.id.slice(pendingPrefix.length),
          });
        }
        await db.meta.delete(marker.id);
      }
      // A delivery may have arrived on the PC since this browser collected.
      // On reset, never retain a cursor belonging to the replaced history.
      if (missing) {
        if (reset) await db.meta.put({ id: cursorId, value: 0 });
        return updates.length === batchSize;
      }
      if (checkpoint.value !== page.cursor || checkpoint.anchor !== page.anchor)
        await db.meta.put({
          id: cursorId,
          value: page.cursor,
          anchor: page.anchor,
        });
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
