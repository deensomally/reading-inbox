import {
  decodeGrounded,
  groundedInstructions,
  groundedSchema,
  groundedVersion,
  miniSnapshot,
  type Diagnostic,
} from "./grounded-summary.ts";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import {
  NotDispatched,
  type SummaryInput,
  type SummaryProvider,
  type ProviderOutput,
} from "./summary-provider.ts";
import { FeedError, digest as hash } from "./types.ts";

export const candidates = {
  "gpt-5.4-nano": { family: "openai", input: 200, output: 1250 },
  "gpt-5.4-mini": { family: "openai", input: 750, output: 4500 },
  "gemini-3.1-flash-lite": { family: "gemini", input: 250, output: 1500 },
  "gemini-3.5-flash-lite": { family: "gemini", input: 300, output: 2500 },
  "qwen3.5:4b": { family: "ollama", input: 0, output: 0 },
  "qwen3.5:2b": { family: "ollama", input: 0, output: 0 },
} as const;
export type Candidate = keyof typeof candidates;
import { localRoot, localTransport } from "./ollama.ts";
const shape = {
  type: "object",
  additionalProperties: false,
  required: ["refused", "paragraphs", "evidence"],
  properties: {
    refused: { type: "boolean" },
    paragraphs: { type: "array", items: { type: "string" } },
    evidence: {
      type: "array",
      items: { type: "array", items: { type: "integer" } },
    },
  },
};
const instructions = (i: SummaryInput) =>
  i.instruction +
  " Return JSON matching the supplied schema. Each evidence array supports the corresponding paragraph. Set refused to true and return empty arrays if the source is insufficient.";
const source = (i: SummaryInput) =>
  JSON.stringify({ coverage: i.coverage, passages: i.passages });
const maxOutput = 1024;
// A byte per possible token, plus framing and the complete structured output schema.
// Actual reported usage settles the reservation after inference.
export const inputBound = (i: SummaryInput) =>
  Buffer.byteLength(instructions(i) + source(i) + JSON.stringify(shape)) + 256;

export const groundedInputBound = (i: SummaryInput) =>
  Buffer.byteLength(
    groundedInstructions(i) + source(i) + JSON.stringify(groundedSchema(i)),
  ) + 256;

interface WireReply {
  id?: string;
  responseId?: string;
  modelVersion?: string;
  model?: string;
  status?: string;
  incomplete_details?: { reason?: string };
  output?: { content?: { type?: string; text?: string }[] }[];
  usage?: { input_tokens: number; output_tokens: number };
  candidates?: {
    finishReason?: string;
    content?: { parts?: { text?: string; thought?: boolean }[] };
  }[];
  usageMetadata?: { promptTokenCount: number; totalTokenCount: number };
  message?: { content: string };
  prompt_eval_count?: number;
  eval_count?: number;
  done_reason?: string;
  load_duration?: number;
}
export interface ModelMetrics {
  servedModel?: string;
  loadMs?: number;
}
export function networkProvider(
  model: Candidate,
  opts: {
    allowExternal?: boolean;
    publicEvaluationHashes?: ReadonlySet<string>;
    geminiNoTrainingAgreement?: string;
    transport?: typeof fetch;
    onMetrics?: (m: ModelMetrics) => void;
    digest?: string;
  } = {},
): SummaryProvider {
  const spec = candidates[model];
  if (!Object.hasOwn(candidates, model)) throw Error("Unknown model.");
  const local = spec.family === "ollama";
  const standardGemini =
    spec.family === "gemini" &&
    !(
      typeof opts.geminiNoTrainingAgreement === "string" &&
      opts.geminiNoTrainingAgreement.trim()
    );
  if (!local && !opts.allowExternal)
    throw Error("External processing needs the owner's approval.");
  if (local && !/^[a-f0-9]{64}$/i.test(opts.digest ?? ""))
    throw Error("A verified installed Ollama digest is required.");
  if (standardGemini && !opts.publicEvaluationHashes?.size)
    throw Error(
      "Standard Gemini abuse monitoring permits policy-enforcement model training. Use an approved public comparison corpus or document a training exclusion for this account and endpoint.",
    );
  const grounded = model === "gpt-5.4-mini";
  const wireModel = grounded ? miniSnapshot : model;
  const http = opts.transport ?? (local ? localTransport : fetch);
  return {
    id: spec.family,
    requiresIndependentReview: true,
    model: local ? model + "@" + opts.digest : wireModel,
    version: grounded ? groundedVersion : undefined,
    location: local ? "local" : "external",
    trainsOnInput: standardGemini ? "policy-enforcement" : false,
    maxOutputTokens: maxOutput,
    microUsdPerThousand: { input: spec.input, output: spec.output },
    inputTokens: grounded ? groundedInputBound : inputBound,
    async generate(i, signal) {
      if (
        standardGemini &&
        !opts.publicEvaluationHashes!.has(
          hash(JSON.stringify(i.passages.map((p) => p.text))),
        )
      )
        throw new FeedError(
          "ineligible",
          "Only frozen public evaluation passages are eligible for this processor.",
          422,
        );
      const system = grounded ? groundedInstructions(i) : instructions(i),
        user = source(i);
      const headers: Record<string, string> = {
        "content-type": "application/json",
      };
      let url: string, body: object;
      if (local) {
        const context = [8192, 16384, 32768].find(
          (n) => n >= inputBound(i) + maxOutput,
        );
        if (!context)
          throw new FeedError(
            "source_limit",
            "This edition exceeds the configured private model context.",
            422,
          );
        const digest = await installedModel(model, http).catch(() => undefined);
        if (digest !== opts.digest) throw new NotDispatched(60000);
        url = localRoot + "/api/chat";
        body = {
          model,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
          format: shape,
          stream: false,
          think: false,
          keep_alive: "5m",
          options: { temperature: 0, num_ctx: context, num_predict: maxOutput },
        };
      } else if (spec.family === "openai") {
        if (!process.env.OPENAI_API_KEY) throw new NotDispatched();
        headers.authorization = "Bearer " + process.env.OPENAI_API_KEY;
        url = "https://api.openai.com/v1/responses";
        body = {
          model: wireModel,
          store: false,
          service_tier: "default",
          instructions: system,
          input: user,
          max_output_tokens: maxOutput,
          reasoning: { effort: "low" },
          text: {
            format: {
              type: "json_schema",
              name: "summary",
              strict: true,
              schema: grounded ? groundedSchema(i) : shape,
            },
          },
        };
      } else {
        if (!process.env.GEMINI_API_KEY) throw new NotDispatched();
        headers["x-goog-api-key"] = process.env.GEMINI_API_KEY;
        url =
          "https://generativelanguage.googleapis.com/v1beta/models/" +
          model +
          ":generateContent";
        body = {
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: "user", parts: [{ text: user }] }],
          generationConfig: {
            maxOutputTokens: maxOutput,
            responseMimeType: "application/json",
            responseJsonSchema: shape,
          },
        };
      }
      const response = await http(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal,
        redirect: "error",
      });
      if (response.status === 429) {
        const retry = response.headers.get("retry-after") ?? "";
        const delay = Number.isFinite(Number(retry))
          ? Number(retry) * 1000
          : Date.parse(retry) - Date.now();
        throw new NotDispatched(
          Math.max(1000, Number.isFinite(delay) ? delay : 60000),
        );
      }
      if (!response.ok) throw Error("Model endpoint unavailable.");
      const d: WireReply = await response.json();
      let raw: string | undefined,
        inputTokens: number | undefined,
        outputTokens: number | undefined;
      if (local) {
        raw = d.done_reason === "length" ? undefined : d.message?.content;
        inputTokens = d.prompt_eval_count;
        outputTokens = d.eval_count;
      } else if (spec.family === "openai") {
        raw =
          d.status === "completed"
            ? d.output
                ?.flatMap((o) => o.content ?? [])
                .filter((t) => t.type === "output_text")
                .map((t) => t.text)
                .join("")
            : undefined;
        inputTokens = d.usage?.input_tokens;
        outputTokens = d.usage?.output_tokens;
      } else {
        raw =
          d.candidates?.[0]?.finishReason === "STOP"
            ? d.candidates[0].content?.parts
                ?.filter((p) => !p.thought)
                .map((p) => p.text)
                .join("")
            : undefined;
        inputTokens = d.usageMetadata?.promptTokenCount;
        outputTokens =
          d.usageMetadata &&
          d.usageMetadata.totalTokenCount - d.usageMetadata.promptTokenCount;
      }
      opts.onMetrics?.({
        servedModel: d.modelVersion ?? d.model ?? model,
        loadMs: local ? Number(d.load_duration ?? 0) / 1e6 : undefined,
      });
      // Preserve reported billing even if JSON is incomplete or violates the schema.
      if (grounded) {
        let diagnostic: Diagnostic | undefined;
        if (d.output?.some((o) => o.content?.some((p) => p.type === "refusal")))
          diagnostic = "native_refusal";
        else if (d.status !== "completed")
          diagnostic =
            d.incomplete_details?.reason === "max_output_tokens"
              ? "output_limit"
              : "incomplete";
        else if (!raw?.trim()) diagnostic = "missing_output";
        let decoded: ReturnType<typeof decodeGrounded> = {
          paragraphs: [],
          evidence: [],
        };
        if (!diagnostic) {
          try {
            decoded = decodeGrounded(JSON.parse(raw!));
          } catch {
            diagnostic = "invalid_json";
          }
        }
        return {
          ...decoded,
          diagnostic: diagnostic ?? decoded.diagnostic,
          reference: d.id,
          inputTokens: inputTokens ?? NaN,
          outputTokens: outputTokens ?? NaN,
        };
      }
      let result: Partial<ProviderOutput> = {};
      try {
        result = JSON.parse(raw ?? "") ?? {};
      } catch {
        /* validation rejects malformed output after settlement */
      }
      return {
        paragraphs: result.refused === false ? (result.paragraphs ?? []) : [],
        evidence: result.refused === false ? (result.evidence ?? []) : [],
        refused:
          result.refused === true &&
          Array.isArray(result.paragraphs) &&
          !result.paragraphs.length &&
          Array.isArray(result.evidence) &&
          !result.evidence.length,
        reference: d.responseId ?? d.id,
        inputTokens: inputTokens ?? NaN,
        outputTokens: outputTokens ?? NaN,
      };
    },
  };
}
export async function installedModel(model: Candidate, http = localTransport) {
  if (candidates[model]?.family !== "ollama")
    throw Error("A local Ollama model is required.");
  const get = async (path: string, body?: object) => {
    const res = await http(localRoot + path, {
      method: body ? "POST" : "GET",
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok)
      throw Error("Start local Ollama and install the selected model.");
    return res.json();
  };
  const tags = await get("/api/tags");
  const metadata = await get("/api/show", { model });
  const tag = tags.models?.find((m: { name: string }) => m.name === model);
  if (
    metadata.remote_model ||
    metadata.remote_host ||
    tag?.remote_model ||
    tag?.remote_host ||
    !metadata.model_info?.["general.architecture"] ||
    !/^[a-f0-9]{64}$/i.test(tag?.digest ?? "")
  )
    throw Error("Local model weights and their digest could not be verified.");
  return tag.digest as string;
}

// A private operating decision is separate from one-off evaluation consent.
export async function operatingProviders(directory: string) {
  const file = join(directory, "operating-models.json");
  if (!existsSync(file)) return {};
  const cfg = JSON.parse(readFileSync(file, "utf8"));
  const local = cfg.local as Candidate;
  if (candidates[local]?.family !== "ollama")
    throw Error("Select an installed local model.");
  const provider = networkProvider(local, { digest: cfg.localDigest });
  if (!cfg.external) return { provider };
  if (
    cfg.ownerApprovedOngoingPaidInference !== true ||
    cfg.noTrainingArrangementConfirmed !== true ||
    !Object.hasOwn(candidates, cfg.external) ||
    candidates[cfg.external as Candidate].family === "ollama"
  )
    throw Error("Missing approved paid operating arrangement.");
  return {
    provider,
    external: networkProvider(cfg.external, {
      allowExternal: true,
      geminiNoTrainingAgreement: cfg.geminiNoTrainingAgreement,
    }),
    externalFor: cfg.externalFor,
  };
}
