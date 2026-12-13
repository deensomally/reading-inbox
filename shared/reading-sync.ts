export const readingStages = [
  "essence",
  "brief",
  "understanding",
  "original",
] as const;
type Stage = (typeof readingStages)[number];

export type ReadingValue =
  | { field: "saved" | "archived"; value: boolean }
  | {
      field: "progress";
      opened: boolean;
      publisherOpened: boolean;
      deepest?: Stage;
      lastStage?: Stage;
    }
  | {
      field: "position";
      stage: Stage;
      top: number;
      fraction?: number;
      revision: string;
    };

export type ReadingEdit = ReadingValue & {
  clock: number;
  at: number;
  op: string;
};
export const fieldKey = (edit: ReadingValue) =>
  edit.field === "position" ? edit.stage : edit.field;
export interface ReadingUpdate {
  articleId: string;
  edit: ReadingEdit;
}
// An anchor binds the numeric cursor to the history in which it was issued.
// It confers no access and is scoped to the authenticated profile.
export interface ReadingBatch {
  anchor?: string;
  cursor: number;
  updates: ReadingUpdate[];
}
export interface ReadingPage {
  anchor?: string;
  reset?: boolean;
  // Accepted writes and resolved conflicts both include the authoritative row.
  // An unknown UUID has no acknowledgement.
  acknowledged?: string[];
  cursor: number;
  more: boolean;
  items: (ReadingUpdate & { seq: number })[];
}
export const batchSize = 64;

// Each flag and each depth has an independent logical clock. A change made
// after seeing another always wins, even if the device clock is behind.
// Concurrent edits use wall time and then a stable unique operation ID.
export function mergeReading(
  previous: ReadingEdit | undefined,
  incoming: ReadingEdit,
): ReadingEdit {
  if (!previous) return incoming;
  const newer =
    incoming.clock !== previous.clock
      ? incoming.clock > previous.clock
      : incoming.at !== previous.at
        ? incoming.at > previous.at
        : incoming.op > previous.op;
  const latest = newer ? incoming : previous;
  if (
    latest.field !== "progress" ||
    previous.field !== "progress" ||
    incoming.field !== "progress"
  )
    return latest;
  const deepest =
    readingStages[
      Math.max(
        readingStages.indexOf(previous.deepest!),
        readingStages.indexOf(incoming.deepest!),
      )
    ];
  if (
    latest.deepest === deepest &&
    latest.opened === (previous.opened || incoming.opened) &&
    latest.publisherOpened ===
      (previous.publisherOpened || incoming.publisherOpened)
  )
    return latest;
  return {
    ...latest,
    opened: previous.opened || incoming.opened,
    publisherOpened: previous.publisherOpened || incoming.publisherOpened,
    deepest,
  };
}
