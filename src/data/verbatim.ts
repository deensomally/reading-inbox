import {
  editionLabel,
  passageRange,
  readableEdition,
} from "../../shared/edition";
import type { Article } from "./model";

// Fixed for the installed app shell so the same reading path opens offline.
export const publisherPassagesOnly = import.meta.env.MODE === "passages";

export function verbatimPassage(a: Article) {
  if (!a.library || !readableEdition(a) || !(a.author || a.publication)) return;
  let source: URL;
  try {
    source = new URL(a.pageUrl || a.publisher || "");
  } catch {
    return;
  }
  if (
    !["http:", "https:"].includes(source.protocol) ||
    source.username ||
    source.password ||
    [...source.searchParams.keys()].some((k) =>
      /^(?:access_token|token|key|signature|password|x-amz-signature)$/iu.test(
        k,
      ),
    )
  )
    return;
  // Live deliveries preserve numbered publisher paragraphs in blocks, including
  // the paragraphs underlying a structured Original. Never stitch disjoint blocks.
  const paragraphs: string[] = [];
  for (const b of a.blocks) {
    if (b.kind !== "paragraph") return;
    paragraphs.push(b.text);
  }
  const range = passageRange(paragraphs);
  if (!range) return;
  const [start, end] = range;
  return {
    revision: a.bodyHash,
    text: paragraphs.slice(start - 1, end).join("\n\n"),
    start,
    end,
    attribution: a.author || a.publication,
    publication: a.publication,
    url: source.href,
    license: a.license,
    coverage: editionLabel(a),
  };
}
