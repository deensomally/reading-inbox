import type { Demand } from "./preparation.ts";

export const batchSizes = [5, 10, 20] as const;
export type BatchSize = (typeof batchSizes)[number];
export type Candidates = Demand["editions"];
export type BatchCommand =
  | { action: "status" }
  | { action: "scan"; editions: Candidates }
  | {
      action: "start";
      id: string;
      previous: string | null;
      size: BatchSize;
      editions: Candidates;
    }
  | { action: "cancel"; id: string };

export interface Batch {
  id: string;
  requested: BatchSize;
  selected: number;
  processed: number;
  ready: number;
  skipped: number;
  cancelled: number;
  phase: "queued" | "generating" | "checking" | "completed" | "cancelled";
}
export type BatchStatus = {
  enabled: boolean;
  automaticPaused: boolean;
  remainingMs: number;
  batch?: Batch;
  // A scan returns indices into the caller's own page. No reading data.
  positions?: number[];
  unmatched?: boolean;
};
export function pending(batch?: Batch) {
  return !!batch && batch.phase !== "completed" && batch.phase !== "cancelled";
}
