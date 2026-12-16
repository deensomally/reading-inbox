// Only these two fields belong to the library. Provider opt-in, preparation
// policy, installation identities, keys and billing are never part of this wire.
export const optionalDepths = ["brief", "understanding"] as const;
export type OptionalDepth = (typeof optionalDepths)[number];
type Choice = Readonly<{ enabled: boolean; clock: number }>;
export type ReadingPreferences = Readonly<Record<OptionalDepth, Choice>>;

export const defaultDepths: ReadingPreferences = {
  brief: { enabled: true, clock: 0 },
  understanding: { enabled: false, clock: 0 },
};
export const fullDepths: ReadingPreferences = {
  brief: defaultDepths.brief,
  understanding: { enabled: true, clock: 1 },
};

export function isPreferences(value: unknown): value is ReadingPreferences {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 2)
    return false;
  return optionalDepths.every((depth) => {
    const choice = (value as ReadingPreferences)[depth];
    return (
      !!choice &&
      typeof choice === "object" &&
      Object.keys(choice).length === 2 &&
      typeof choice.enabled === "boolean" &&
      Number.isSafeInteger(choice.clock) &&
      choice.clock >= 0 &&
      choice.clock <= 1_000_000_000 &&
      (choice.clock !== 0 || choice.enabled === defaultDepths[depth].enabled)
    );
  });
}

export function setDepth(
  prefs: ReadingPreferences,
  depth: OptionalDepth,
  enabled: boolean,
): ReadingPreferences {
  const prior = prefs[depth];
  if (prior.enabled === enabled) return prefs;
  const next = { ...prefs, [depth]: { enabled, clock: prior.clock + 1 } };
  if (!isPreferences(next)) throw Error("Cannot save this reading preference.");
  return next;
}

// A deliberate change advances only its own logical clock. Concurrent
// conflicts at the same version resolve to off, regardless of device time.
export function mergeDepths(
  local: ReadingPreferences,
  other: ReadingPreferences,
): ReadingPreferences {
  const winner = (a: Choice, b: Choice) =>
    b.clock > a.clock || (b.clock === a.clock && !b.enabled && a.enabled)
      ? b
      : a;
  const brief = winner(local.brief, other.brief);
  const understanding = winner(local.understanding, other.understanding);
  return brief === local.brief && understanding === local.understanding
    ? local
    : { brief, understanding };
}

export function depthEnabled(
  prefs: ReadingPreferences,
  depth: OptionalDepth | "essence" | "original",
) {
  return depth === "original" || depth === "essence" || prefs[depth].enabled;
}
