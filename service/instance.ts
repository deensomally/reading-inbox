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
