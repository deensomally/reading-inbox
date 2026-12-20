import { assessEvidence } from "../../shared/depth-evidence";
import { readableEdition } from "../../shared/edition";
import { usefulDepth } from "../../shared/reading-depth";
import {
  depthEnabled,
  type ReadingPreferences,
} from "../../shared/reading-preferences";
import {
  summaryDepths,
  type Depth,
  type DepthIntent,
} from "../../shared/summary";
import type { Article, Stage } from "./model";

export type ReaderPath = {
  supported: readonly Depth[];
  recommended: readonly Depth[];
  limitation?: string;
};

const unrestricted = { supported: summaryDepths, recommended: summaryDepths };
const originalOnly = { supported: [], recommended: [] };

// Decide only from this edition. A network failure, a paused engine or an
// empty cache says nothing about how much evidence the publisher supplied.
export function readerPath(
  a: Article,
  adaptive: boolean,
  passageMode: boolean,
): ReaderPath {
  if (!a.library)
    return a.permissions.display && a.coverage !== "missing"
      ? unrestricted
      : originalOnly;
  if (!readableEdition(a)) return originalOnly;
  if (passageMode) return unrestricted;
  if (!a.permissions.summarise)
    return {
      ...originalOnly,
      limitation: "This edition doesn’t permit summaries.",
    };

  // Live deliveries use the same ordered paragraphs as the collector,
  // including when a structured document is rendered in Original.
  const paragraphs = a.blocks.flatMap((b) =>
    b.kind === "paragraph" ? [b.text] : [],
  );
  const evidence = assessEvidence({
    paragraphs,
    coverage: a.coverage,
    document: a.document,
  });
  const supported = summaryDepths.filter((d) => evidence(d).admit);
  if (!supported.length)
    return {
      ...originalOnly,
      limitation: "Too little context for a reliable summary.",
    };
  const limit = adaptive ? usefulDepth(paragraphs) : "understanding";
  return {
    supported,
    recommended: supported.filter(
      (d) => summaryDepths.indexOf(d) <= summaryDepths.indexOf(limit),
    ),
  };
}

// Resolve before mounting the reader so an impossible or hidden route cannot
// briefly start a request or record a visit to a different reading depth.
export function readingRoute(
  path: ReaderPath,
  depths: ReadingPreferences,
  requested: Stage,
  intent?: DepthIntent,
  cached: readonly Depth[] = [],
): { stage: Stage; intent?: DepthIntent } {
  if (requested === "original") return { stage: requested };
  if (!depthEnabled(depths, requested))
    return path.supported.length
      ? { stage: "essence", intent: "cached" }
      : { stage: "original" };
  if (intent === "cached" && cached.includes(requested))
    return { stage: requested, intent };
  if (!path.supported.length) return { stage: "original" };
  if ((intent ? path.supported : path.recommended).includes(requested))
    return { stage: requested, intent };
  // Never advance to Understanding automatically or substitute new work for
  // a stale explicit link. A headline may open the supported Essence instead.
  return {
    stage: "essence",
    intent: intent || requested === "understanding" ? "cached" : undefined,
  };
}
