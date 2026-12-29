// Service-owned preferences are independent of engine activation and any paid budget.
export interface PreparationOptions {
  fresh: boolean;
  history: boolean;
  paused: boolean;
  initial: number;
  batch: number;
  minutes: number;
  continuous?: boolean;
  // An optional window for historical work, in the collector's local hours.
  hours: { start: number; end: number } | null;
}
export const preparationDefaults: PreparationOptions = {
  fresh: true,
  history: false,
  paused: false,
  initial: 50,
  batch: 25,
  minutes: 30,
  hours: null,
};
export const candidateLimit = 240;
export const windowLifetime = 15 * 60000;
export type Demand = {
  // Random per open list, unrelated to any browser or service credential.
  view: string;
  extend: boolean;
  // A large jump needs only a batch, but retires the disconnected range.
  replace?: boolean;
  editions: { id: string; revision: string }[];
};
export interface PreparedWindow {
  // Positions in the submitted candidate list. No remote identity is disclosed.
  positions: number[];
}
export type PreparationHint = Pick<PreparationOptions, "initial" | "batch"> & {
  active: boolean;
};
export const exclusions = {
  permission: "Publisher or usage restriction",
  missing: "No retained text",
  technical: "Storage or extraction limitation",
  withdrawn: "Withdrawn",
  evidence: "Insufficient evidence",
  length: "Source too long",
} as const;
export type Exclusion = keyof typeof exclusions;
export type Availability = {
  total: number;
  readable: number;
  eligible: number;
  eligibleMissing: number;
  accepted: number;
  queued: number;
  processing: number;
  failed: number;
  excluded: Record<Exclusion, number>;
};
export interface PreparationStatus extends Availability {
  role: "home" | "laptop";
  enabled: boolean;
  options: PreparationOptions;
  inWindow: boolean;
  spentMs: number;
  remainingMs: number;
  estimatedMs?: number;
  samples: number;
  latest?: { total: number; ready: number; unverified: number };
}
