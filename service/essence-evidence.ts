// Lexical retrieval only. The normal validator and the complete source
// reviewer must approve any change. Never let similarity verify a quotation.
const words = (value: string) =>
  new Set(
    (value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(
      (w) => w.length > 2 || /\p{N}/u.test(w),
    ),
  );
export const numbers = (text: string): string[] =>
  text.match(/[$£€]?\p{N}+(?:[.,:]\p{N}+)*%?/gu) ?? [];

export function bestEvidence(
  passages: readonly string[],
  text: string,
  original: number[],
  valid: (ids: number[]) => boolean,
): number[] | undefined {
  const names = new Set(
    (text.match(/\b\p{Lu}[\p{L}-]{2,}/gu) ?? []).map((w) => w.toLowerCase()),
  );
  const limits = new Set([
    "unless",
    "only",
    "may",
    "might",
    "could",
    "without",
    "never",
    "not",
    "unlikely",
    "perhaps",
    "except",
  ]);
  const terms = [...words(text)],
    sets = passages.map(words);
  if (!terms.length || !sets.length) return;
  const weights = terms.map(
    (w) =>
      (1 +
        Math.log(
          (sets.length + 1) / (1 + sets.filter((s) => s.has(w)).length),
        )) *
      (/\p{N}/u.test(w)
        ? 3
        : names.has(w) || limits.has(w)
          ? 1.8
          : /^(the|and|that|for|from|with|are|has|was|says|this|into|one|but)$/.test(
                w,
              )
            ? 0.1
            : 1),
  );
  const rows = sets.map((s, i) => ({
    id: i + 1,
    weights: terms.map((w, j) => (s.has(w) ? weights[j] : 0)),
    size: s.size,
  }));
  const total = (v: number[]) => v.reduce((x, y) => x + y, 0);
  const rank = rows
    .map((r) => ({ id: r.id, score: total(r.weights) / (1 + 0.001 * r.size) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);
  const required = numbers(text);
  const matching = rank
    .filter((r) =>
      numbers(passages[r.id - 1]).some((n) => required.includes(n)),
    )
    .slice(0, 8);
  // Two cited, twelve high-scoring and up to eight numeric matches. Bound
  // comparisons even for long, repetitive tables and timelines.
  const pool = [
    ...new Set([
      ...original,
      ...rank.slice(0, 12).map((r) => r.id),
      ...matching.map((r) => r.id),
    ]),
  ].filter((n) => Number.isSafeInteger(n) && n >= 1 && n <= rows.length);
  const choices: { ids: number[]; score: number }[] = [];
  for (const n of pool) {
    const a = rows[n - 1].weights;
    choices.push({ ids: [n], score: total(a) });
    for (const m of pool) {
      if (m <= n) continue;
      const b = rows[m - 1].weights;
      const together = total(a.map((w, i) => Math.max(w, b[i])));
      if (together > Math.max(total(a), total(b)) + 0.01)
        choices.push({ ids: [n, m], score: together - 1 });
    }
  }
  return choices
    .sort((a, b) => b.score - a.score || a.ids.length - b.ids.length)
    .find((c) => valid(c.ids))?.ids;
}
