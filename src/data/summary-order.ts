import { ServiceError, type BrowserSession } from "./connection";
import type { Library } from "./store";

const stream = "summary/stream";
export type Snapshot = { start?: string; boot?: string; serial: number };

export class ReadingRejection extends ServiceError {
  readonly snapshot: Snapshot;
  constructor(error: ServiceError, snapshot: Snapshot) {
    super(error.status, error.code, error.message);
    this.snapshot = snapshot;
  }
}

// Capture which collector the shared profile knew *before* dispatch. Only a
// request made against that state may introduce a different boot. In particular,
// a response in transit across a restart cannot switch us back to its old boot.
export async function readingRequest<T>(
  db: Library,
  session: Pick<BrowserSession, "request">,
  path: string,
  data?: unknown,
  beforeSend?: () => Promise<void>,
) {
  const snapshot: Snapshot = {
    start: (await db.meta.get(stream))?.anchor,
    serial: 0,
  };
  const value = await session
    .request<T>(
      path,
      data === undefined ? "GET" : "POST",
      data,
      (header) => {
        if (!header) return;
        const [boot, serial] = header.split("/");
        if (
          !boot ||
          !Number.isSafeInteger(Number(serial)) ||
          Number(serial) <= 0
        )
          throw Error("Unknown reading snapshot.");
        snapshot.boot = boot;
        snapshot.serial = Number(serial);
      },
      beforeSend,
    )
    .catch((error: unknown) => {
      if (error instanceof ServiceError)
        throw new ReadingRejection(error, snapshot);
      throw error;
    });
  return { value, snapshot };
}

// Call only inside the same IndexedDB write transaction as the accepted
// pointers. The order is assigned at the service, independent of tab clocks,
// browser dispatch order, article revision, and network completion order.
// Keep confirmations separate so they don't invalidate the whole live feed.
export async function acceptSnapshots(
  db: Library,
  entries: { key: string; snapshot: Snapshot }[],
) {
  const previous = await db.meta.get(stream);
  let boot = previous?.anchor;
  let retry = false;
  const ids = entries.map((e) => "summary/" + e.key);
  const prior = await db.meta.bulkGet(ids);
  const writes: { id: string; anchor: string; value: number }[] = [];
  const accepted = entries.map(({ snapshot: s }, i) => {
    if (!s.boot) return !boot; // Older, unstamped collector during an upgrade.
    if (s.boot !== boot) {
      if (boot !== s.start) {
        // The order between two different collector sessions cannot be
        // inferred from random IDs. Ask again before advancing a cursor.
        retry = true;
        return false;
      }
      boot = s.boot;
    }
    if (prior[i]?.anchor === boot && prior[i]!.value >= s.serial) return false;
    writes.push({ id: ids[i], anchor: boot, value: s.serial });
    return true;
  });
  if (boot && boot !== previous?.anchor)
    writes.push({ id: stream, anchor: boot, value: 0 });
  if (writes.length) await db.meta.bulkPut(writes);
  return { accepted, retry };
}
