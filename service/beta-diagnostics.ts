import type { Catalog } from "./catalog.ts";
import {
  decodeGrounded,
  groundedVersion,
  InvalidSummary,
  type Diagnostic,
  type ValidationDetail,
} from "./grounded-summary.ts";
import {
  reviewVersion,
  assessClaims,
  type PreparedReview,
} from "./claim-review.ts";
import {
  validateOutput,
  promptVersion,
  type SummaryInput,
} from "./summary-provider.ts";
import type { TerraReply, UnverifiedReceipt } from "./terra.ts";
import { digest, FeedError } from "./types.ts";
import { readableEdition } from "../shared/edition.ts";
import { repeatsSummary } from "../shared/reading-depth.ts";

const validator = "beta-grounding-1";
const storageError = () =>
  new FeedError(
    "diagnostic_storage",
    "Private diagnostics could not be saved. Inspect the local ledger before taking further action.",
    503,
  );
type Usage = number | bigint;
interface Snapshot {
  model: string;
  effort: string;
  prompt: string;
  instructionsHash: string;
  schemaHash: string;
  validator: string;
  input: SummaryInput;
  review?: PreparedReview;
  recovery?: {
    generation: number;
    originalHash: string;
    derivedHash: string;
    before: string;
    after: string;
  };
}
type ResponseRecord = { reported?: UnverifiedReceipt["reported"] } & Pick<
  TerraReply,
  "final"
> &
  Partial<Pick<TerraReply, "diagnostic" | "receipt" | "metering">>;
export interface Outcome {
  status: string;
  reason?: string;
  detail?: ValidationDetail;
  earlier?: string[];
}

// Runs inside the same transaction as the reservation. Prove this record is
// writable before sending anything. A full store with active calls fails closed.
export function beginDiagnostic(
  c: Catalog,
  usage: Usage,
  id: string,
  revision: string,
  phase: string,
  input: SummaryInput,
  wire: string,
  review?: PreparedReview,
  recovery?: Snapshot["recovery"],
) {
  try {
    const db = c.db,
      now = Date.now();
    db.prepare("DELETE FROM beta_diagnostics WHERE created < ?").run(
      now - 7 * 86400000,
    );
    db.exec(`DELETE FROM beta_diagnostics WHERE usage_id IN (
      SELECT usage_id FROM beta_diagnostics WHERE json_extract(outcome,'$.status') NOT IN ('awaiting_response','unreviewed')
      ORDER BY usage_id LIMIT (SELECT max(0,count(*)-11) FROM beta_diagnostics))`);
    if (
      Number(db.prepare("SELECT count(*) n FROM beta_diagnostics").get()!.n) >=
      12
    )
      throw storageError();
    const packet = JSON.parse(wire);
    const payload = JSON.parse(packet.input);
    const snapshot: Snapshot = {
      model: packet.model,
      effort: packet.reasoning.effort,
      prompt: review ? reviewVersion : groundedVersion + "/" + promptVersion,
      instructionsHash: digest(packet.instructions),
      schemaHash: digest(JSON.stringify(packet.text.format)),
      validator,
      input: { ...input, passages: payload.passages },
      ...(recovery && { recovery }),
      ...(review && { review: { binding: review.binding, packet: payload } }),
    };
    db.prepare("INSERT INTO beta_diagnostics VALUES(?,?,?,?,?,?,?,NULL,?)").run(
      usage,
      id,
      revision,
      now,
      input.depth,
      phase,
      JSON.stringify(snapshot),
      JSON.stringify({ status: "awaiting_response" }),
    );
  } catch {
    throw storageError();
  }
}
export function recordResponse(
  c: Catalog,
  usage: Usage,
  response: ResponseRecord,
) {
  try {
    if (
      !c.db
        .prepare(
          "UPDATE beta_diagnostics SET response=?, outcome=? WHERE usage_id=?",
        )
        .run(
          JSON.stringify(response),
          JSON.stringify({ status: "unreviewed" }),
          usage,
        ).changes
    )
      throw storageError();
  } catch {
    throw storageError();
  }
}
export function recordOutcome(c: Catalog, usage: Usage, outcome: Outcome) {
  try {
    if (
      !c.db
        .prepare("UPDATE beta_diagnostics SET outcome=? WHERE usage_id=?")
        .run(JSON.stringify(outcome), usage).changes
    )
      throw storageError();
  } catch {
    throw storageError();
  }
}

// One mechanical validator for the live path and offline replay. No claim
// judgement takes place here. The provider's returned JSON stays untouched.
export function validateDraft(
  input: SummaryInput,
  value: unknown,
  diagnostic?: Diagnostic,
) {
  const decoded = decodeGrounded(value);
  const draft = {
    ...decoded,
    diagnostic: diagnostic ?? decoded.diagnostic,
    inputTokens: 0,
    outputTokens: 0,
  };
  if (draft.refused)
    throw new FeedError(
      "insufficient_evidence",
      "The available text does not support this depth.",
    );
  validateOutput(input, draft, false, true);
  return draft;
}
export function draftRejection(error: unknown): Outcome {
  if (error instanceof InvalidSummary)
    return {
      status: "mechanical_rejection",
      reason: error.reason,
      ...(error.detail && { detail: error.detail }),
    };
  if (error instanceof FeedError && error.code === "insufficient_evidence")
    return { status: "refused", reason: error.code };
  throw error;
}
export function listDiagnostics(c: Catalog) {
  c.db
    .prepare("DELETE FROM beta_diagnostics WHERE created < ?")
    .run(Date.now() - 7 * 86400000);
  return c.db
    .prepare(
      "SELECT usage_id,article_id,revision,depth,phase,created,json_extract(outcome,'$.status') status,json_extract(outcome,'$.detail.kind') kind FROM beta_diagnostics ORDER BY usage_id DESC",
    )
    .all();
}
export function inspectDiagnostic(c: Catalog, id: number) {
  listDiagnostics(c);
  const row = c.db
    .prepare(
      "SELECT d.*,u.owner,u.state,u.micros,r.reference FROM beta_diagnostics d JOIN ai_usage u ON u.id=d.usage_id JOIN ai_receipts r ON r.usage_id=d.usage_id WHERE d.usage_id=?",
    )
    .get(id);
  if (!row) throw Error("No retained diagnostic for that ledger entry.");
  const edition = c.article(String(row.owner), String(row.article_id));
  if (edition.revision !== row.revision || !readableEdition(edition)) {
    deleteDiagnostic(c, id);
    throw Error("The publisher edition is no longer retained.");
  }
  const request: Snapshot = JSON.parse(String(row.request)),
    response: ResponseRecord | null =
      row.response && JSON.parse(String(row.response)),
    outcome: Outcome = JSON.parse(String(row.outcome));
  const detail = outcome.detail;
  let answer: unknown;
  if (response) {
    try {
      answer = JSON.parse(response.final.raw);
    } catch {
      /* Invalid JSON remains available verbatim. */
    }
  }
  // Display spaces, invisible characters and Unicode code points alongside the
  // untouched strings; the comparison itself remains exact and case-sensitive.
  const visible = (s: string) =>
    s.replace(
      /[^!-~]/gu,
      (ch) => "\\u{" + ch.codePointAt(0)!.toString(16).toUpperCase() + "}",
    );
  const comparison = detail && {
    quotation: detail.quotation,
    visibleQuotation: detail.quotation && visible(detail.quotation),
    passages: detail.passageIds?.map((id) => {
      const text = request.input.passages.find((p) => p.id === id)?.text;
      return { id, text, visibleText: text && visible(text) };
    }),
  };
  return {
    usageId: id,
    articleId: String(row.article_id),
    revision: String(row.revision),
    depth: String(row.depth),
    phase: String(row.phase),
    classification: "Private unreviewed provider output",
    request,
    response,
    answer,
    outcome,
    comparison,
    ledger: { state: row.state, micros: row.micros, reference: row.reference },
  };
}
export function deleteDiagnostic(c: Catalog, id: number) {
  return c.db.prepare("DELETE FROM beta_diagnostics WHERE usage_id=?").run(id)
    .changes;
}
export function replayDiagnostic(
  record: ReturnType<typeof inspectDiagnostic>,
): Outcome {
  const { request, response, outcome } = record;
  if (request.validator !== validator)
    throw Error("Replay requires the recorded validator version.");
  if (!response?.receipt)
    throw Error("No final answer with a validated usage receipt to replay.");
  let value: unknown;
  try {
    value = JSON.parse(response.final.raw);
  } catch {
    /* The recorded provider diagnostic determines malformed JSON handling. */
  }
  if (request.review) {
    const verdict = response.diagnostic
      ? "invalid"
      : assessClaims(request.review, request.review.binding, value);
    return { status: "source_review", reason: verdict };
  }
  try {
    const draft = validateDraft(request.input, value, response.diagnostic);
    if (outcome.earlier && repeatsSummary(draft.paragraphs, outcome.earlier))
      return { status: "depth_repeats", earlier: outcome.earlier };
    return { status: "mechanically_valid" };
  } catch (error) {
    return draftRejection(error);
  }
}
