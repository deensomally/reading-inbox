import { readableEdition, unfinishedPassage } from "../../shared/edition";
import { originalText } from "../../shared/original";
import type { Article } from "./model";
import type { Library } from "./store";

const boilerplate =
  /\b(?:photo(?:graph)?s? (?:by|credit|courtesy)|(?:image|illustration|graphic|picture)s? (?:by|via|courtesy of)|pictured (?:here|above|below)|courtesy of|all rights reserved|subscribe|unsubscribe|sign up|sign in|click here|read (?:more|online)|view (?:in|on)|open in|share (?:this|on)|buy now|get (?:access|a discount)|claim (?:your|a) |sponsor(?:ed)? by|free trial|promo code|support (?:my|this|our) (?:work|publication)|join (?:my|our)|paid subscriber|upgrade to|newsletter|advertisement|sponsored|privacy policy|table of contents|next (?:post|article)|previous (?:post|article)|back to top|skip to|accept cookies|https?|www)\b|\b(?:photo(?:graph)?|image|figure|illustration|credit|caption|source)s?\s*[:©]|[©…]|\.\.\./iu;
const qualifies =
  /^(?:but|however|yet|although|though|nevertheless|except|despite|even so|on the other hand|in fact|in reality|in contrast|by contrast|that said|still|contrary to|nonetheless|at the same time|unfortunately|the (?:caveat|problem|exception|study (?:did not|could not|does not|cannot)|(?:authors|researchers) (?:caution|warn)|limitations?|evidence (?:is|was) limited)|only|actually|to be (?:clear|fair)|this (?:does|did|is|was)|those (?:results|numbers))\b/iu;
const dependent =
  /^(?:it|this|these|that|those|she|he|they|therefore|so|also|and|then|instead|as a result|for example|in other words|for instance|or|meanwhile|such|its|their|his|her|here (?:are|is)|because of this)\b/iu;
function prose(text: string) {
  return (
    /^[\p{Lu}\p{Lt}\p{Lo}]/u.test(text.trim()) &&
    /[.!?。！？][”’"')\]]*$/u.test(text.trim()) &&
    !unfinishedPassage(text) &&
    !boilerplate.test(text) &&
    // Avoid excerpting one end of a quotation or an aside.
    !/[“”"]/.test(text) &&
    (text.match(/\(/g)?.length ?? 0) === (text.match(/\)/g)?.length ?? 0)
  );
}

// Never generate, stitch unrelated lines, trim a quotation mid-paragraph or
// take a caption, heading or list item from a structured publisher page.
export function previousPassage(a: Article) {
  if (
    !a.library ||
    a.backupEdition ||
    !readableEdition(a) ||
    !a.permissions.copy ||
    a.coverage === "excerpt" ||
    a.subscriberOnly ||
    !a.title.trim() ||
    !a.publication.trim()
  )
    return;
  const eligible =
    a.document &&
    new Set(
      a.document.nodes.flatMap((node) =>
        typeof node !== "string" && node.tag === "p"
          ? [originalText(node.children)]
          : [],
      ),
    );
  const paragraphs = a.blocks.map((b) =>
    b.kind === "paragraph" ? b.text : "",
  );
  const allowed = (text: string) =>
    prose(text) && (!eligible || eligible.has(text));
  for (let i = 0; i < Math.min(8, paragraphs.length); i++) {
    const first = paragraphs[i];
    if (
      first.length < 88 ||
      first.length > 380 ||
      !allowed(first) ||
      dependent.test(first.trim()) ||
      qualifies.test(first.trim())
    )
      continue;
    let end = i;
    while (paragraphs[end + 1] && qualifies.test(paragraphs[end + 1].trim()))
      end++;
    const lines = paragraphs.slice(i, end + 1);
    const text = lines.join("\n\n");
    if (text.length > 480 || !lines.every(allowed)) continue;
    return {
      id: a.id,
      revision: a.bodyHash,
      text,
      publication: a.publication,
      title: a.title,
      author: a.author,
      coverage: a.coverage,
    };
  }
}
export type PreviousPassage = NonNullable<ReturnType<typeof previousPassage>>;

export async function previousPassages(library: Library) {
  // Only read bodies while this experience is visible. A reading needs to
  // have been opened. Saving something for later alone does not qualify.
  const opened = (await library.states.toArray())
    .filter((s) => s.opened)
    .sort(
      (a, b) =>
        Number(b.saved) - Number(a.saved) ||
        (b.modified?.progress ?? 0) - (a.modified?.progress ?? 0),
    );
  const quotes: PreviousPassage[] = [];
  const seen = new Set<string>();
  for (
    let start = 0;
    start < opened.length && quotes.length < 12;
    start += 10
  ) {
    const ids = opened.slice(start, start + 10).map((s) => s.id);
    const rows = (await library.articleList.bulkGet(ids)).filter(
      (row) =>
        row?.passageRevision &&
        !row.subscriberOnly &&
        row.editionCoverage !== "excerpt",
    );
    if (!rows.length) continue;
    const articles = await library.articles.bulkGet(rows.map((row) => row!.id));
    for (const [i, a] of articles.entries()) {
      if (quotes.length >= 12) break;
      if (!a || rows[i]?.passageRevision !== a.bodyHash) continue;
      const quote = previousPassage(a);
      if (quote && !seen.has(quote.text)) {
        quotes.push(quote);
        seen.add(quote.text);
      }
    }
  }
  return quotes;
}
