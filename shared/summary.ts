export const summaryDepths = ["essence", "brief", "understanding"] as const;
export type Depth = (typeof summaryDepths)[number];
export type Coverage = "complete" | "excerpt" | "unverified";
export interface StageSummary {
  depth: Depth;
  revision: string;
  coverage: Coverage;
  engine: string;
  paragraphs: string[];
  evidence: number[][];
}
export interface AISettings {
  enabled: boolean;
  capCents: number;
  engine: string;
  month: string;
  inputTokens: number;
  outputTokens: number;
  estimatedMicros: number;
  reservedMicros: number;
}
