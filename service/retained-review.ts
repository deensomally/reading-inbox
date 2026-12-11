import {
  betaEngine,
  betaModel,
  betaPolicy,
  type StageSummary,
} from "../shared/summary.ts";
import { displayableSummary } from "../shared/edition.ts";
import { repeatsSummary } from "../shared/reading-depth.ts";
import type { Catalog } from "./catalog.ts";
import type { ProcessingBasis } from "./config.ts";
import {
  inspectDiagnostic,
  replayDiagnostic,
  validateDraft,
} from "./beta-diagnostics.ts";
import { prepareClaimReview } from "./claim-review.ts";
import { depthEvidence } from "./depth-evidence.ts";
import { checkSummarySource, summaryCacheKey } from "./summaries.ts";
import { summaryInput } from "./summary-provider.ts";
import { reviewEnvelope, foregroundBounds } from "./terra.ts";
import { digest } from "./types.ts";

const depth = "understanding";
const before = "In the excerpt",
  after = "In the available text";

// Recreate the exact derivative from the retained response on each check.
// No editable draft, extra copy of the original, or extension of its lifetime.
export function retainedReview(
  c: Catalog,
  owner: string,
  generation: number,
  held: number,
  bases: ProcessingBasis[],
  now: number,
  installationCap: number,
) {
  const { db } = c;
  const pref = db
    .prepare("SELECT * FROM beta_preferences WHERE owner=?")
    .get(owner);
  if (
    pref?.enabled !== 0 ||
    pref.policy !== betaPolicy ||
    pref.cap_cents !== 25 ||
    installationCap !== 25
  )
    throw Error("Keep the personal beta paused with both limits at 25 cents.");
  const record = inspectDiagnostic(c, generation);
  const { articleId: id, revision, request, response, outcome } = record;
  const a = c.article(owner, id);
  checkSummarySource(
    a,
    revision,
    { id: "openai", location: "external" },
    bases,
    now,
    true,
  );
  if (a.coverage !== "unverified" || !depthEvidence(a, depth).admit)
    throw Error("Expected an eligible edition with unverified completeness.");

  const cacheKey = (d: StageSummary["depth"]) =>
    summaryCacheKey(owner, id, revision, a, d, betaEngine);
  const key = cacheKey(depth),
    attempt = key + "/diagnostic-once/" + held;
  const usage = db.prepare(
    "SELECT u.*,r.reference FROM ai_usage u JOIN ai_receipts r ON r.usage_id=u.id WHERE u.id=? AND u.owner=? AND u.key=? AND r.location='external' AND r.engine=?",
  );
  const hold = usage.get(
    held,
    owner,
    key + "/generate",
    betaEngine + "/generate",
  );
  const paid = usage.get(
    generation,
    owner,
    attempt + "/generate",
    betaEngine + "/generate",
  );
  const receipt = response?.receipt;
  if (
    hold?.state !== "reserved" ||
    Number(hold.micros) <= 0 ||
    paid?.state !== "settled" ||
    !receipt?.reference ||
    receipt.reference !== paid.reference ||
    receipt.micros !== paid.micros ||
    receipt.inputTokens !== paid.input_tokens ||
    receipt.outputTokens !== paid.output_tokens
  )
    throw Error(
      "The reservation or generation receipt does not match this attempt.",
    );

  const input = {
    ...summaryInput(a.paragraphs, depth, a.coverage),
    personalBeta: true,
  };
  if (
    record.phase !== "generate" ||
    record.depth !== depth ||
    request.model !== betaModel ||
    request.effort !== "medium" ||
    request.review ||
    JSON.stringify(input) !== JSON.stringify(request.input) ||
    outcome.status !== "mechanical_rejection" ||
    outcome.reason !== "edition_narration" ||
    !response ||
    response.diagnostic ||
    replayDiagnostic(record).reason !== outcome.reason
  )
    throw Error(
      "Expected the original edition-wording rejection for this source.",
    );

  const raw = response.final.raw;
  // Replay above has already checked the shape, quotations and passage IDs.
  const original = JSON.parse(raw);
  const lead = original.answer.paragraphs[0];
  if (
    !/^In the excerpt(?:,\s+|['’]s\s+)\S/u.test(lead.text) ||
    raw.split(before).length !== 2
  )
    throw Error("Only the unambiguous leading scope can be replaced.");
  const derived = raw.replace(before, after);
  lead.text = after + lead.text.slice(before.length);
  const candidate = JSON.parse(derived);
  const draft = validateDraft(input, candidate);
  if (
    JSON.stringify(original) !== JSON.stringify(candidate) ||
    draft.paragraphs.some(
      (p, i) => p !== candidate.answer.paragraphs[i].text,
    ) ||
    !draft.anchors
  )
    throw Error("The draft must differ only in the leading scope.");

  const cache = db.prepare("SELECT result FROM ai_cache WHERE key=?");
  if (
    cache.get(key) ||
    db.prepare("SELECT 1 FROM beta_work WHERE key=?").get(key)
  )
    throw Error("Understanding is cached or already in progress.");
  for (const d of ["essence", "brief"] as const) {
    const previous = cache.get(cacheKey(d));
    if (!previous) continue;
    const saved: StageSummary = JSON.parse(String(previous.result));
    if (
      !displayableSummary(
        saved,
        revision,
        a.coverage,
        d,
        a.paragraphs.length,
      ) ||
      repeatsSummary(draft.paragraphs, saved.paragraphs)
    )
      throw Error("Check the shallower cached depth before proceeding.");
  }
  const summary: StageSummary = {
    depth,
    revision,
    engine: betaEngine,
    coverage: a.coverage,
    paragraphs: draft.paragraphs,
    evidence: draft.evidence,
  };
  const review = prepareClaimReview(
    a,
    depth,
    { ...summary, anchors: draft.anchors },
    true,
  );
  if (
    !review ||
    !displayableSummary(
      summary,
      revision,
      a.coverage,
      depth,
      a.paragraphs.length,
    )
  )
    throw Error("The draft cannot be reviewed and displayed for this edition.");
  const packet = reviewEnvelope(review);
  const bounds = foregroundBounds(input);
  const combined = receipt.micros + packet.maximum;
  if (
    receipt.micros > bounds.generate ||
    packet.maximum > bounds.review ||
    combined > bounds.maximum
  )
    throw Error("Review exceeds the foreground bound.");
  const recovery = {
    generation,
    originalHash: digest(raw),
    derivedHash: digest(derived),
    before,
    after,
  };
  const fingerprint = digest(
    JSON.stringify([
      owner,
      attempt,
      hold.micros,
      receipt,
      request,
      recovery,
      review.binding,
      digest(packet.wire),
      packet.maximum,
      bounds.maximum,
      pref.generation,
    ]),
  );
  const plan = {
    generation,
    held,
    article: id,
    revision,
    phase: "source_review",
    calls: 1,
    maximum: packet.maximum,
    combined,
    ceiling: bounds.maximum,
    fingerprint,
  };
  const reservation = {
    owner,
    key: attempt + "/review",
    engine: betaEngine + "/review",
    location: "external" as const,
    now,
    maximum: packet.maximum,
    installationCap,
    personalCap: pref.cap_cents,
    paidBeta: true,
  };
  return {
    plan,
    summary,
    key,
    attempt,
    reservation,
    review,
    packet,
    input,
    recovery,
  };
}
