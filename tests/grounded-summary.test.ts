import { expect, it, vi } from "vitest";
import {
  groundedProse,
  proseSentences,
  decodeGrounded,
  repairInstruction,
  groundedVersion,
} from "../service/grounded-summary.ts";
import { summaryInput, validateOutput } from "../service/summary-provider.ts";
import { networkProvider } from "../service/model-providers.ts";

const input = summaryInput(
  [
    "Dr. Reed measured 1.2 units.",
    "The researchers cautioned that the result may change.",
  ],
  "essence",
  "excerpt",
);
it("counts grammatical prose and separates only aligned trailing references", () => {
  for (const s of [
    "Dr. Reed measured 1.2 units.",
    "J. R. Reed said “It may change.”",
  ])
    expect(proseSentences(s)).toBe(1);
  for (const s of [
    "Dr. Reed measured 1.2 units. It may change.",
    "Reed said “It may change.” It did.",
    "The answer is A. This is separate.",
  ])
    expect(proseSentences(s)).toBe(2);
  for (const s of [
    "Dr. Reed measured 1.2 units. [1]",
    "Dr. Reed measured 1.2 units [1].",
  ])
    expect(groundedProse(s, [1])).toBe(input.passages[0].text);
  expect(groundedProse("It may change. [1, 2]", [2, 1])).toBe("It may change.");
  expect(() => groundedProse("It may change. [2]", [1])).toThrow(
    /citation_conflict/,
  );
  expect(() => groundedProse("It may change [1] despite this.", [1])).toThrow(
    /inline_citation/,
  );
  expect(groundedProse("The interval is (1, 2).", [1])).toBe(
    "The interval is (1, 2).",
  );
});
it("ignores matching parenthesized citation fragments after a full stop without deleting real sentences or parenthetical data", () => {
  for (const tail of ["(1, 2)", "(1)(2)"]) {
    expect(
      groundedProse("The report qualifies the finding. " + tail, [1, 2]),
    ).toBe("The report qualifies the finding.");
    expect(
      proseSentences(
        groundedProse("One finding. Another finding. " + tail, [1, 2]),
      ),
    ).toBe(2);
  }
  expect(groundedProse("The point was (1, 2).", [1, 2])).toBe(
    "The point was (1, 2).",
  );
  expect(() =>
    groundedProse("The report qualifies the finding. (2)", [1]),
  ).toThrow(/citation_conflict/);
  expect(() =>
    groundedProse("The report qualifies the finding. (1)", [1, 2]),
  ).toThrow(/citation_conflict/);
});
it("retains all sentences, checks quoted support against the actual cited passage, and keeps evidence failures terminal", () => {
  const run = (text: string, id: number, quote: string) =>
    validateOutput(
      input,
      {
        paragraphs: [text],
        evidence: [[id]],
        anchors: [[quote]],
        inputTokens: 5,
        outputTokens: 8,
      },
      false,
      true,
    );
  expect(() =>
    run(input.passages[0].text + " [1]", 1, "measured 1.2"),
  ).not.toThrow();
  expect(() =>
    run(input.passages[0].text + " It may change.", 1, "measured"),
  ).toThrow(/sentence_count/);
  expect(() => run(input.passages[0].text, 2, "measured")).toThrow(
    /unsupported_anchor/,
  );
  expect(() => run(input.passages[0].text, 3, "measured")).toThrow(
    /invalid_passage/,
  );
  expect(
    decodeGrounded({
      answer: { kind: "insufficient_evidence", paragraphs: [] },
    }).diagnostic,
  ).toBe("answer_shape");
  for (const d of [
    "invalid_passage",
    "missing_evidence",
    "unsupported_anchor",
    "output_limit",
    "native_refusal",
    "answer_shape",
    "unknown",
  ])
    expect(repairInstruction(d)).toBeUndefined();
});
it("diagnoses wire failures after reading billing, separately from an evidence refusal", async () => {
  vi.stubEnv("OPENAI_API_KEY", "fixture");
  try {
    for (const [packet, expected] of [
      [
        {
          status: "incomplete",
          incomplete_details: { reason: "max_output_tokens" },
        },
        "output_limit",
      ],
      [
        { status: "completed", output: [{ content: [{ type: "refusal" }] }] },
        "native_refusal",
      ],
      [{ status: "completed", output: [] }, "missing_output"],
      [
        {
          status: "completed",
          output: [{ content: [{ type: "output_text", text: "{" }] }],
        },
        "invalid_json",
      ],
      [
        {
          status: "completed",
          output: [{ content: [{ type: "output_text", text: "{}" }] }],
        },
        "answer_shape",
      ],
    ] as const) {
      const p = networkProvider("gpt-5.4-mini", {
        allowExternal: true,
        transport: async () =>
          Response.json({
            ...packet,
            usage: { input_tokens: 11, output_tokens: 9 },
          }),
      });
      expect(p.version).toBe(groundedVersion);
      expect(
        await p.generate(input, new AbortController().signal),
      ).toMatchObject({
        diagnostic: expected,
        inputTokens: 11,
        outputTokens: 9,
      });
    }
  } finally {
    vi.unstubAllEnvs();
  }
});
