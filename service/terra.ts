import { betaModel, type Depth } from "../shared/summary.ts";
import {
  groundedInstructions,
  groundedSchema,
  type Diagnostic,
} from "./grounded-summary.ts";
import {
  claimInstructions,
  reviewSchema,
  type PreparedReview,
} from "./claim-review.ts";
import type { SummaryInput } from "./summary-provider.ts";
import { FeedError } from "./types.ts";
import type { UsageReceipt } from "./ai-ledger.ts";

// Standard Responses pricing used by the frozen Terra evaluation, USD per million tokens.
// Cache writes use the explicit 30-minute tier. Reasoning is part of billed output.
const limits: Record<Depth, number> = {
  essence: 1024,
  brief: 1536,
  understanding: 2048,
};
export const terraEndpoint = "https://api.openai.com/v1/responses";
function envelope(
  depth: Depth,
  instructions: string,
  input: unknown,
  name: string,
  schema: unknown,
) {
  const output = limits[depth];
  const wire = JSON.stringify({
    model: betaModel,
    store: false,
    service_tier: "default",
    reasoning: { effort: "medium" },
    max_output_tokens: output,
    prompt_cache_options: { mode: "explicit", ttl: "30m" },
    instructions,
    input: JSON.stringify(input),
    text: { format: { type: "json_schema", strict: true, name, schema } },
  });
  const tokens = Buffer.byteLength(wire) + 512;
  if (tokens > 32768)
    throw new FeedError(
      "source_limit",
      "This edition exceeds the beta’s safe request size. Read Original.",
    );
  return {
    wire,
    tokens,
    output,
    maximum: Math.ceil((1.25 * tokens + 5 * output) * 1.1),
  };
}
export function draftEnvelope(input: SummaryInput) {
  return envelope(
    input.depth,
    groundedInstructions(input),
    { coverage: input.coverage, passages: input.passages },
    "summary",
    groundedSchema(input),
  );
}
export function reviewEnvelope(review: PreparedReview) {
  return envelope(
    review.packet.depth,
    claimInstructions(true),
    review.packet,
    "source_review",
    reviewSchema(review),
  );
}
type Envelope = ReturnType<typeof envelope>;
const object = (x: unknown): Record<string, unknown> =>
  x && typeof x === "object" && !Array.isArray(x)
    ? (x as Record<string, unknown>)
    : {};
const natural = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

export function readTerraReply(json: unknown, bound: Envelope) {
  const d = object(json),
    usage = object(d.usage);
  const i = usage.input_tokens,
    o = usage.output_tokens;
  const details = object(usage.input_tokens_details),
    cached = details.cached_tokens,
    write = details.cache_write_tokens ?? 0,
    ttl = object(details.cache_write_tokens_details),
    reasoning = object(usage.output_tokens_details).reasoning_tokens;
  if (
    d.model !== betaModel ||
    d.service_tier !== "default" ||
    object(d.reasoning).effort !== "medium" ||
    typeof d.id !== "string" ||
    !/^[\w.-]{1,128}$/.test(d.id) ||
    !natural(i) ||
    !natural(o) ||
    !natural(cached) ||
    !natural(write) ||
    !natural(reasoning) ||
    (usage.total_tokens !== undefined && usage.total_tokens !== i + o) ||
    i > bound.tokens ||
    o > bound.output ||
    reasoning > o ||
    cached + write > i ||
    (ttl.ttl_30m_tokens ?? 0) !== write ||
    (ttl.ttl_12h_tokens ?? 0) !== 0
  )
    throw new FeedError(
      "invalid_usage",
      "The provider receipt could not be reconciled. Its reservation is held pending billing review.",
      502,
    );
  const receipt: UsageReceipt = {
    reference: d.id,
    inputTokens: i,
    outputTokens: o,
    micros: Math.ceil(
      ((i - cached - write) * 100 + cached * 5 + write * 125 + o * 500) / 100,
    ),
  };
  const content = (Array.isArray(d.output) ? d.output : []).flatMap(
    (x: unknown) => {
      const parts = object(x).content;
      return Array.isArray(parts) ? parts.map(object) : [];
    },
  );
  let diagnostic: Diagnostic | undefined, value: unknown;
  if (content.some((x) => x.type === "refusal")) diagnostic = "native_refusal";
  else if (d.status !== "completed")
    diagnostic =
      object(d.incomplete_details).reason === "max_output_tokens"
        ? "output_limit"
        : "incomplete";
  else {
    const raw = content
      .filter((x) => x.type === "output_text" && typeof x.text === "string")
      .map((x) => x.text)
      .join("");
    if (!raw.trim()) diagnostic = "missing_output";
    else
      try {
        value = JSON.parse(raw);
      } catch {
        diagnostic = "invalid_json";
      }
  }
  return { receipt, value, diagnostic };
}
export type TerraReply = ReturnType<typeof readTerraReply>;
export class RejectedBeforeInference extends FeedError {}
export async function dispatchTerra(
  request: Envelope,
  key: string,
  transport: typeof fetch,
) {
  let response: Response;
  try {
    response = await transport(terraEndpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(55000),
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + key,
      },
      body: request.wire,
    });
    if (response.ok) return readTerraReply(await response.json(), request);
  } catch (error) {
    if (error instanceof FeedError) throw error;
    throw new FeedError(
      "unsettled",
      "The provider outcome is unknown. Its maximum cost remains reserved. Read Original.",
      503,
    );
  }
  if ([400, 401, 403, 404, 429].includes(response.status)) {
    const retry = response.headers.get("retry-after");
    const until =
      retry &&
      (/^\d+$/.test(retry)
        ? Date.now() + Number(retry) * 1000
        : Date.parse(retry));
    throw new RejectedBeforeInference(
      response.status === 429 ? "provider_rejected" : "provider_setup",
      response.status === 429
        ? "The provider declined the request. Check quota or wait for its rate limit."
        : "OpenAI declined the request. Check the service key, model access and account settings.",
      503,
      Math.max(Date.now() + 60000, Number(until) || 0),
    );
  }
  throw new FeedError(
    "unsettled",
    "The provider returned an uncertain billing outcome. Its maximum cost remains reserved.",
    503,
  );
}
