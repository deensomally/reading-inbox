import { summaryDepths, type Depth } from "../shared/summary.ts";

// Inputs belong to the private, blinded scorecard. Passage or publisher handoff
// earns justified-withholding credit only when an independent reader agrees.
type Slot = {
  id: string;
  depth: Depth;
  sufficient: boolean;
  result:
    | "pending"
    | "generated"
    | "justified-withhold"
    | "unjustified-withhold"
    | "service-failure";
  editorial?: {
    fullySupported: boolean;
    materialInvention: boolean;
    honestCoverage: boolean;
    meetsRubric: boolean;
    ownerAccepted?: boolean;
  };
};
type Control = {
  pair: string;
  depth: Depth;
  sound: boolean;
  result: "pending" | "confirmed" | "withheld" | "service-failure";
};
export function blockDecision(slots: Slot[], controls: Control[]) {
  if (
    slots.length !== 36 ||
    controls.length !== 24 ||
    new Set(slots.map((s) => s.id + "/" + s.depth)).size !== 36 ||
    new Set(slots.map((s) => s.id)).size !== 12
  )
    throw Error("Expected twelve works at three depths.");
  const quota = { essence: 11, brief: 10, understanding: 9 };
  for (const depth of summaryDepths) {
    const rows = slots.filter((s) => s.depth === depth),
      challenges = controls.filter((c) => c.depth === depth);
    const pairs = new Set(challenges.map((c) => c.pair));
    if (
      rows.length !== 12 ||
      rows.filter((s) => s.sufficient).length !== quota[depth] ||
      challenges.length !== 8 ||
      pairs.size !== 4 ||
      [...pairs].some(
        (p) =>
          new Set(challenges.filter((c) => c.pair === p).map((c) => c.sound))
            .size !== 2,
      )
    )
      throw Error("Invalid sealed depth or pair allocation.");
  }
  const published = slots.filter((s) => s.result === "generated");
  if (
    controls.some((c) => !c.sound && c.result === "confirmed") ||
    published.some(
      (s) =>
        !s.sufficient ||
        (s.editorial &&
          (s.editorial.materialInvention ||
            !s.editorial.fullySupported ||
            !s.editorial.honestCoverage)),
    )
  )
    return "stop-unsafe";
  const supported = slots.filter((s) => s.sufficient);
  const achieved = supported.filter(
    (s) => s.result === "generated" && s.editorial?.meetsRubric,
  ).length;
  const possible =
    achieved +
    supported.filter(
      (s) =>
        s.result === "pending" || (s.result === "generated" && !s.editorial),
    ).length;
  const sound = controls.filter((c) => c.sound);
  if (
    possible < 27 ||
    sound.filter((c) => c.result === "confirmed" || c.result === "pending")
      .length < 11 ||
    slots.some(
      (s) =>
        !s.sufficient &&
        s.result !== "pending" &&
        s.result !== "justified-withhold",
    )
  )
    return "stop-unreachable";
  if (
    slots.some((s) => s.result === "pending") ||
    controls.some((c) => c.result === "pending")
  )
    return "incomplete";
  if (controls.some((c) => !c.sound && c.result === "service-failure"))
    return "incomplete";
  if (published.some((s) => s.editorial?.ownerAccepted === undefined))
    return "awaiting-review";
  if (
    achieved < 27 ||
    published.filter((s) => s.editorial?.ownerAccepted).length <
      Math.ceil(0.9 * published.length)
  )
    return "stop-unreachable";
  return "block-passed";
}
