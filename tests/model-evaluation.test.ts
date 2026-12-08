import { it, expect, vi } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { networkProvider, type Candidate } from "../service/model-providers.ts";
import { groundedVersion } from "../service/grounded-summary.ts";
import { promptVersion, summaryInput } from "../service/summary-provider.ts";
import { Summaries } from "../service/summaries.ts";
import { digest } from "../service/types.ts";
import { Catalog } from "../service/catalog.ts";
import { reconcile } from "../service/billing.ts";
import { approvedBudget } from "../evaluation/run.ts";
import { manifest } from "../evaluation/corpus.ts";
import { score } from "../evaluation/review.ts";
import { localTransport } from "../service/ollama.ts";

const input = summaryInput(
  ["The local weather service measured the afternoon temperature."],
  "essence",
  "excerpt",
);
const output = {
  paragraphs: ["The weather service measured the afternoon temperature."],
  evidence: [[1]],
  refused: false,
};
it.each([
  "gpt-5.4-mini",
  "gpt-5.4-nano",
  "gemini-3.1-flash-lite",
  "gemini-3.5-flash-lite",
] as Candidate[])(
  "uses the approved endpoint, equivalent untrusted passages, no tools and reported usage for %s",
  async (model) => {
    const openai = model.startsWith("gpt");
    const transport = vi.fn<typeof fetch>(async () =>
      Response.json(
        openai
          ? {
              id: "receipt",
              status: "completed",
              output: [
                {
                  content: [
                    {
                      type: "output_text",
                      text: JSON.stringify(
                        model === "gpt-5.4-mini"
                          ? {
                              answer: {
                                kind: "answered",
                                paragraphs: [
                                  {
                                    text: output.paragraphs[0],
                                    evidence: [
                                      { id: 1, quote: "weather service" },
                                    ],
                                  },
                                ],
                              },
                            }
                          : output,
                      ),
                    },
                  ],
                },
              ],
              usage: { input_tokens: 80, output_tokens: 23 },
            }
          : {
              responseId: "receipt",
              candidates: [
                {
                  finishReason: "STOP",
                  content: { parts: [{ text: JSON.stringify(output) }] },
                },
              ],
              usageMetadata: { promptTokenCount: 80, totalTokenCount: 103 },
            },
      ),
    );
    expect(() => networkProvider(model, { transport })).toThrow();
    vi.stubEnv(
      openai ? "OPENAI_API_KEY" : "GEMINI_API_KEY",
      "fictional-test-value",
    );
    try {
      const p = networkProvider(model, {
        transport,
        allowExternal: true,
        publicEvaluationHashes: new Set([
          digest(JSON.stringify(input.passages.map((p) => p.text))),
        ]),
      });
      const result = await p.generate(input, new AbortController().signal);
      expect(result).toMatchObject({
        ...output,
        inputTokens: 80,
        outputTokens: 23,
        reference: "receipt",
      });
      const [url, init] = transport.mock.calls[0];
      expect(String(url)).not.toContain("fictional-test-value");
      expect(new URL(String(url)).hostname).toBe(
        openai ? "api.openai.com" : "generativelanguage.googleapis.com",
      );
      const body = JSON.parse(String(init?.body));
      expect(body.tools).toBeUndefined();
      if (openai) expect(body.store).toBe(false);
      expect(
        JSON.parse(openai ? body.input : body.contents[0].parts[0].text),
      ).toEqual({ coverage: "excerpt", passages: input.passages });
      expect(init?.redirect).toBe("error");
    } finally {
      vi.unstubAllEnvs();
    }
  },
);
it("checks installed local weights before sending source and rejects remote model aliases or redirects", async () => {
  const sha = "1".repeat(64),
    model = "qwen3.5:4b";
  let cloud = false;
  const transport = vi.fn<typeof fetch>(async (url) => {
    const path = new URL(String(url)).pathname;
    expect(new URL(String(url)).hostname).toBe("127.0.0.1");
    return Response.json(
      path === "/api/tags"
        ? { models: [{ name: model, digest: sha }] }
        : path === "/api/show"
          ? {
              remote_host: cloud ? "cloud.invalid" : undefined,
              model_info: { "general.architecture": "qwen" },
            }
          : {
              message: { content: JSON.stringify(output) },
              eval_count: 21,
              prompt_eval_count: 98,
            },
    );
  });
  const p = networkProvider(model, { transport, digest: sha });
  expect(await p.generate(input, new AbortController().signal)).toMatchObject({
    evidence: [[1]],
    inputTokens: 98,
    outputTokens: 21,
  });
  cloud = true;
  await expect(
    p.generate(input, new AbortController().signal),
  ).rejects.toThrow();
  expect(
    transport.mock.calls.filter(([url]) => String(url).endsWith("/chat")),
  ).toHaveLength(1);
  await expect(
    localTransport("https://example.org/api/chat"),
  ).rejects.toThrow();
});
it("requires an unexpired per-model paid arrangement, pins the whole corpus and gates human scores on evidence", () => {
  const dir = mkdtempSync(join(tmpdir(), "rb-eval-"));
  try {
    const file = join(dir, "approval.json");
    writeFileSync(
      file,
      JSON.stringify({
        models: ["gpt-5.4-mini"],
        paidNoTraining: true,
        maximumCents: 120,
        expires: "2026-12-20T00:00:00Z",
        promptVersion: groundedVersion,
      }),
    );
    expect(approvedBudget("gpt-5.4-mini", file, Date.UTC(2026, 11, 2))).toBe(
      120,
    );
    expect(() => approvedBudget("gpt-5.4-nano", file, 0)).toThrow();
    expect(() =>
      approvedBudget("gpt-5.4-mini", file, Date.UTC(2027, 0, 1)),
    ).toThrow();
    expect(manifest).toHaveLength(24);
    expect(new Set(manifest.map((c) => c.topic)).size).toBe(6);
    expect(manifest.every((c) => /^[0-9a-f]{64}$/.test(c.expectedHash))).toBe(
      true,
    );
    expect(
      score({
        ratings: [4, 4, 4, 4, 0],
        accepted: true,
        invention: true,
        unsupported: false,
        partial: "accurate",
        refusal: "inapplicable",
      }),
    ).toEqual({ qualified: false, points: 90 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it("reconciles uncertain billing exactly once with actual cost and tokens", () => {
  const db = new Catalog(":memory:");
  try {
    db.db.exec(
      "INSERT INTO ai_usage(key,owner,month,state,micros) VALUES('trial','owner','2026-12','reserved',1000); INSERT INTO ai_receipts(usage_id,engine,location,started) VALUES(1,'model','external',1)",
    );
    reconcile(db, 1, 25, 41, 7, "invoice-1");
    reconcile(db, 1, 25, 41, 7, "invoice-1");
    expect(() => reconcile(db, 1, 0, 0, 0, "invoice-1")).toThrow();
    expect(db.db.prepare("SELECT * FROM ai_usage").get()).toMatchObject({
      state: "settled",
      micros: 25,
      input_tokens: 41,
      output_tokens: 7,
    });
  } finally {
    db.close();
  }
});

it("confines standard Gemini terms to the frozen public corpus and rejects private operation before dispatch", async () => {
  const transport = vi.fn<typeof fetch>();
  expect(() =>
    networkProvider("gemini-3.5-flash-lite", {
      allowExternal: true,
      transport,
    }),
  ).toThrow(/policy-enforcement/);
  const provider = networkProvider("gemini-3.5-flash-lite", {
    allowExternal: true,
    transport,
    publicEvaluationHashes: new Set([
      digest(JSON.stringify(["Public benchmark passage."])),
    ]),
  });
  const db = new Catalog(":memory:");
  try {
    expect(() => new Summaries(db, { provider })).toThrow(
      /exclude the library/,
    );
    await expect(
      provider.generate(input, new AbortController().signal),
    ).rejects.toMatchObject({ code: "ineligible" });
    expect(transport).not.toHaveBeenCalled();
  } finally {
    db.close();
  }
});
it("requires separate acknowledgement of Gemini safety-model terms for the public evaluation", () => {
  const dir = mkdtempSync(join(tmpdir(), "rb-monitoring-")),
    file = join(dir, "approval.json");
  const base = {
    models: ["gemini-3.5-flash-lite"],
    paidNoTraining: true,
    maximumCents: 120,
    expires: "2026-12-20T00:00:00Z",
    promptVersion,
  };
  try {
    writeFileSync(file, JSON.stringify(base));
    expect(() => approvedBudget("gemini-3.5-flash-lite", file, 0)).toThrow();
    writeFileSync(
      file,
      JSON.stringify({ ...base, paidGeminiPublicCorpusOnly: true }),
    );
    expect(approvedBudget("gemini-3.5-flash-lite", file, 0)).toBe(120);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("uses a hash-scoped CC BY 2.5 grant only in the public evaluation catalogue", async () => {
  const { seed, licensedNewsService } = await import("../evaluation/run.ts");
  const { simulatedProvider } = await import("../service/summary-provider.ts");
  const db = new Catalog(":memory:");
  const paragraphs = ["The publication reported a rise in passenger numbers."],
    hash = digest(JSON.stringify(paragraphs));
  const news = {
    ...manifest.find((c) => c.host === "en.wikinews.org")!,
    paragraphs,
    expectedHash: hash,
    hash,
    url: "https://en.wikinews.org/w/index.php?oldid=4820028",
    coverage: "complete" as const,
    license: "CC BY 2.5",
  };
  try {
    seed(db, [news]);
    const provider = {
      ...simulatedProvider(),
      id: "test-external",
      location: "external" as const,
    };
    const article = db.articles("evaluation", 1).items[0];
    expect(() =>
      new Summaries(db, { provider }).request(
        "evaluation",
        article.id,
        article.revision,
        "essence",
      ),
    ).toThrow();
    const reviewed = licensedNewsService(db, { provider }, [news], provider.id);
    await expect(
      reviewed.service.request(
        "evaluation",
        article.id,
        article.revision,
        "essence",
      ),
    ).resolves.toMatchObject({ depth: "essence", evidence: [[1]] });
    const unrelated = licensedNewsService(
      db,
      { provider },
      [{ ...news, hash: "changed" }],
      provider.id,
    );
    expect(() =>
      unrelated.service.request(
        "evaluation",
        article.id,
        article.revision,
        "essence",
      ),
    ).toThrow();
  } finally {
    db.close();
  }
});
