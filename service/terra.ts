import { betaDeadlines, betaModel, type Depth } from "../shared/summary.ts";
import {
  groundedInstructions,
  repairReasons,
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
    stream: true,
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
    depth,
    tokens,
    output,
    maximum: maximumCharge(tokens, output),
  };
}
const maximumCharge = (input: number, output: number) =>
  Math.ceil((1.25 * input + 5 * output) * 1.1);
export const maximumReviewCharge = (depth: Depth) =>
  maximumCharge(32768, limits[depth]);
export function draftEnvelope(input: SummaryInput) {
  return envelope(
    input.depth,
    groundedInstructions(input),
    { coverage: input.coverage, passages: input.passages },
    "summary",
    groundedSchema(input),
  );
}
// Pricing only. Recovery shares the original foreground ceiling without
// entering the generation or format-repair loop.
export function foregroundBounds(input: SummaryInput) {
  const generate = draftEnvelope(input).maximum;
  const repair = Math.max(
    ...repairReasons.map(
      (repair) => draftEnvelope({ ...input, repair }).maximum,
    ),
  );
  const review = maximumReviewCharge(input.depth);
  const maximum = generate + repair + review;
  return { generate, repair, review, maximum };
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
  const content = (Array.isArray(d.output) ? d.output : []).flatMap(
    (x: unknown) => {
      const parts = object(x).content;
      return Array.isArray(parts) ? parts.map(object) : [];
    },
  );
  const raw = content
    .filter((x) => x.type === "output_text" && typeof x.text === "string")
    .map((x) => x.text)
    .join("");
  const final = {
    raw,
    refusals: content
      .filter((x) => x.type === "refusal" && typeof x.refusal === "string")
      .map((x) => String(x.refusal)),
  };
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
    throw new UnverifiedReceipt(final, {
      reference:
        typeof d.id === "string" && /^[\w.-]{1,128}$/.test(d.id) ? d.id : null,
      inputTokens: observedCount(i),
      outputTokens: observedCount(o),
      cachedTokens: observedCount(cached),
      cacheWriteTokens: observedCount(write),
      reasoningTokens: observedCount(reasoning),
      totalTokens: observedCount(usage.total_tokens),
    });
  const receipt: UsageReceipt = {
    reference: d.id,
    inputTokens: i,
    outputTokens: o,
    micros: Math.ceil(
      ((i - cached - write) * 100 + cached * 5 + write * 125 + o * 500) / 100,
    ),
  };
  let diagnostic: Diagnostic | undefined, value: unknown;
  if (content.some((x) => x.type === "refusal")) diagnostic = "native_refusal";
  else if (d.status !== "completed")
    diagnostic =
      object(d.incomplete_details).reason === "max_output_tokens"
        ? "output_limit"
        : "incomplete";
  else {
    if (!raw.trim()) diagnostic = "missing_output";
    else
      try {
        value = JSON.parse(raw);
      } catch {
        diagnostic = "invalid_json";
      }
  }
  return {
    receipt,
    value,
    diagnostic,
    final,
    metering: { cached, write, reasoning },
  };
}
export type TerraReply = ReturnType<typeof readTerraReply>;
const observedCount = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
export class UnverifiedReceipt extends FeedError {
  readonly reported: Record<string, number | string | null>;
  readonly final: { raw: string; refusals: string[] };
  constructor(
    final: { raw: string; refusals: string[] },
    reported: UnverifiedReceipt["reported"],
  ) {
    super(
      "invalid_usage",
      "The provider receipt could not be reconciled. Its reservation is held pending billing review.",
      502,
    );
    this.final = final;
    this.reported = reported;
  }
}
export class RejectedBeforeInference extends FeedError {}
export class IncompleteDispatch extends FeedError {
  readonly diagnostic: string;
  constructor(diagnostic: string) {
    const why =
      diagnostic === "provider_idle_timeout"
        ? "The provider stopped responding before it supplied a receipt."
        : diagnostic === "provider_total_timeout"
          ? "The provider exceeded the time allowed for this step."
          : "The service did not receive a complete provider response.";
    super(
      "unsettled",
      why +
        " Its maximum cost remains reserved. Reopening this depth will not repeat the charge.",
      503,
    );
    this.diagnostic = diagnostic;
  }
}

// Ignore draft deltas. Only a terminal Responses event carries the complete
// structured output and receipt required for the independent source review.
async function streamedReply(
  response: Response,
  bound: Envelope,
  progress: () => void,
) {
  if (!response.body) throw new IncompleteDispatch("provider_stream_ended");
  const reader = response.body.getReader(),
    decoder = new TextDecoder();
  let tail = "",
    data: string[] = [],
    size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) throw new IncompleteDispatch("provider_stream_ended");
      tail += decoder.decode(chunk.value, { stream: true });
      const lines = tail.split(/\r?\n/u);
      tail = lines.pop()!;
      for (const line of lines) {
        if (line.startsWith("data:")) {
          const value = line.slice(5).trimStart();
          data.push(value);
          size += value.length;
        } else if (!line && data.length) {
          const event = object(JSON.parse(data.join("\n")));
          data = [];
          size = 0;
          if (
            event.type === "response.completed" ||
            event.type === "response.incomplete" ||
            (event.type === "response.failed" && object(event.response).usage)
          ) {
            if ("response." + object(event.response).status !== event.type)
              throw new IncompleteDispatch("provider_stream_invalid");
            return readTerraReply(event.response, bound);
          }
          if (event.type === "error" || event.type === "response.failed")
            throw new IncompleteDispatch("provider_stream_failed");
          if (
            typeof event.type === "string" &&
            event.type.startsWith("response.")
          )
            progress();
        }
        if (size > 512000)
          throw new IncompleteDispatch("provider_stream_invalid");
      }
      if (tail.length > 512000)
        throw new IncompleteDispatch("provider_stream_invalid");
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function dispatchTerra(
  request: Envelope,
  key: string,
  transport: typeof fetch,
  stop?: AbortSignal,
) {
  let response: Response;
  const controller = new AbortController();
  const { idle, total } = betaDeadlines[request.depth];
  const abort = (reason: string) =>
    controller.abort(new IncompleteDispatch(reason));
  let inactivity: ReturnType<typeof setTimeout>;
  const progress = () => {
    clearTimeout(inactivity);
    inactivity = setTimeout(() => abort("provider_idle_timeout"), idle);
  };
  const deadline = setTimeout(() => abort("provider_total_timeout"), total);
  progress();
  try {
    response = await transport(terraEndpoint, {
      method: "POST",
      redirect: "error",
      signal: stop
        ? AbortSignal.any([controller.signal, stop])
        : controller.signal,
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + key,
      },
      body: request.wire,
    });
    if (response.ok) {
      if (response.headers.get("content-type")?.includes("text/event-stream"))
        return await streamedReply(response, request, progress);
      return readTerraReply(await response.json(), request);
    }
  } catch (error) {
    if (controller.signal.aborted) throw controller.signal.reason;
    if (error instanceof FeedError) throw error;
    throw new IncompleteDispatch(
      error instanceof SyntaxError
        ? "provider_response_invalid"
        : "provider_connection",
    );
  } finally {
    clearTimeout(deadline);
    clearTimeout(inactivity!);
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
  throw new IncompleteDispatch("provider_http_failure");
}
