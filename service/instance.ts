import { DatabaseSync } from "node:sqlite";

// A process-owned SQLite lock, separate from the library. The OS releases
// it on a crash. Never infer ownership by PID or remove a stale lock file.
export function acquireInstance(path: string) {
  const lock = new DatabaseSync(path);
  try {
    // Let a very short, concurrent status probe finish first.
    lock.exec("PRAGMA busy_timeout=150; BEGIN IMMEDIATE");
    return () => lock.close();
  } catch (error) {
    lock.close();
    if ((error as { errcode?: number }).errcode === 5) return;
    throw error;
  }
}

// The parent can disappear between fork() and the first line of reader
// startup. Ask it to confirm *after* locking, before opening the library.
// Once confirmed, an independent maintenance probe will see the held lock.
export async function confirmSupervisor() {
  if (!process.connected || !process.send) return false;
  const confirmation = Promise.withResolvers<boolean>();
  const lost = () => confirmation.resolve(false);
  const response = (message: unknown) =>
    confirmation.resolve(message === "start");
  const timeout = setTimeout(lost, 10000);
  process.once("disconnect", lost);
  process.once("message", response);
  try {
    process.send("locked", (error: Error | null) => {
      if (error) lost();
    });
    return await confirmation.promise;
  } finally {
    clearTimeout(timeout);
    process.off("disconnect", lost);
    process.off("message", response);
  }
}
