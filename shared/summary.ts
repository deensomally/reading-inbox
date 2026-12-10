export const summaryDepths = ["essence", "brief", "understanding"] as const;
export type Depth = (typeof summaryDepths)[number];
export type Coverage = "complete" | "excerpt" | "unverified";
export const betaModel = "gpt-6.1-terra";
export const betaPolicy = "personal-beta-1";
export const betaEngine = "openai/" + betaModel + "/medium/" + betaPolicy;
export interface StageSummary {
  depth: Depth;
  revision: string;
  coverage: Coverage;
  engine: string;
  paragraphs: string[];
  evidence: number[][];
  advisory?: boolean;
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
  beta?: {
    keyPresent: boolean;
    maxCapCents: number;
    historical: number;
    pending: number;
    budgetDeferred: number;
    unavailable: number;
  };
}
