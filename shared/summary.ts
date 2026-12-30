export const summaryDepths = ["essence", "brief", "understanding"] as const;
export type DepthIntent = "detail" | "cached";
export type Depth = (typeof summaryDepths)[number];
export type Coverage = "complete" | "excerpt" | "unverified";
export const betaModel = "gpt-6.1-terra";
// Each metered phase has both an inactivity limit and an absolute deadline.
export const betaDeadlines = {
  essence: { idle: 55000, total: 75000 },
  brief: { idle: 55000, total: 90000 },
  understanding: { idle: 90000, total: 120000 },
} as const;
export const qwenEngine = "ollama/qwen35-4b/4310275f6cc7/local-review-1";
// Identifies retired PR 32 quotations in existing caches and peer messages.
export const extractPrefix = "Source extract · ";
export const qwenEssenceEngine = qwenEngine + "/essence-2";
export const qwenFeedEngine = qwenEngine + "/alternate-feed-1";
export const qwenMailEngine = qwenEngine + "/newsletter-1";
export const qwenPastedEngine = qwenEngine + "/pasted-essence-1";
export const betaPolicy = "personal-beta-1";
export const betaEngine = "openai/" + betaModel + "/medium/" + betaPolicy;
export interface StageSummary {
  newsletter?: true;
  recovered?: "publisher" | "description";
  pasted?: true;
  descriptionOnly?: true;
  depth: Depth;
  revision: string;
  coverage: Coverage;
  engine: string;
  paragraphs: string[];
  evidence: number[][];
  advisory?: boolean;
  reviewIssues?: import("./essence-review.ts").ReviewIssue[];
  sampled?: boolean;
}
export interface AISettings {
  localQwen?: true;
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
