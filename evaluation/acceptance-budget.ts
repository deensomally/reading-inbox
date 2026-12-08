// Price and capacity envelope only. This module cannot dispatch requests.
import { summaryDepths, type Depth } from "../shared/summary.ts";
const outputLimit: Record<Depth, number> = {
  essence: 1024,
  brief: 1536,
  understanding: 2048,
};
export const inputs = { generation: 8192, verification: 16384 };
export function reservedMicros(kind: keyof typeof inputs, depth: Depth) {
  // Maximum 30-minute input write at $1.25/M, all output at $5/M, plus 10%.
  return Math.ceil(((5 * inputs[kind] + 20 * outputLimit[depth]) * 11) / 40);
}
export function blockBudget() {
  const first = 12,
    naturalReviews = 12,
    challengeReviews = 8,
    repairs = 2;
  const requests =
    summaryDepths.length * (first + naturalReviews + challengeReviews) +
    repairs;
  const micros =
    summaryDepths.reduce(
      (n, d) =>
        n +
        first * reservedMicros("generation", d) +
        (naturalReviews + challengeReviews) * reservedMicros("verification", d),
      0,
    ) +
    repairs * reservedMicros("generation", "understanding");
  return { requests, micros, keyCents: Math.ceil(micros / 10000) };
}
