import { betaModel } from "../../shared/summary.ts";
import { terraEndpoint } from "../../service/terra.ts";
import { rss } from "../feeds/publisher.ts";

export const source = [
  "Two gauges at the inlet recorded higher water on Monday.",
  "The readings may reflect the wind because Monday was unusually windy.",
  "However, the harbour office has not yet checked the instruments.",
];
export const fixtureFeed = (
  title = "Inlet report",
  parts = source,
  licence = "https://creativecommons.org/licenses/by/4.0/",
) =>
  rss(
    "<item><guid>inlet</guid><title>" +
      title +
      "</title><link>/inlet</link><author>June Bell</author><description><![CDATA[" +
      parts.map((t) => "<p>" + t + "</p>").join("") +
      "]]></description></item>",
    "<copyright>" + licence + "</copyright>",
  );

export interface TestWire {
  model: string;
  store: boolean;
  service_tier: string;
  reasoning: { effort: string };
  max_output_tokens: number;
  instructions: string;
  input: string;
  text: { format: { name: string; strict: boolean; schema: unknown } };
}
interface ClaimUnit {
  id: string;
  text: string;
  cited: number[];
}
export function soundReview(wire: TestWire) {
  const { units } = JSON.parse(wire.input) as { units: ClaimUnit[] };
  return {
    workAtDepth: "supported",
    faithful: "supported",
    units: units.map((u) => ({
      id: u.id,
      claims: [{ text: u.text, status: "supported", passages: u.cited }],
    })),
  };
}
export function groundedAnswer(wire: TestWire) {
  const { passages } = JSON.parse(wire.input) as {
    passages: { text: string }[];
  };
  const p = (text: string, ids: number[]) => ({
    text,
    evidence: ids.map((id) => ({ id, quote: passages[id - 1].text })),
  });
  const lead =
    "Two inlet gauges indicated higher water on Monday, pending instrument checks.";
  const paragraphs =
    wire.max_output_tokens === 1024
      ? [p(lead, [1, 3])]
      : wire.max_output_tokens === 1536
        ? [p(lead + " Wind is one possible explanation.", [1, 2, 3])]
        : [
            p("Monday’s readings were higher at both gauges.", [1]),
            p(
              "Wind may help explain the rise, and the harbour office still needs to check the gauges.",
              [2, 3],
            ),
          ];
  return { answer: { kind: "answered", paragraphs } };
}
export function recordedResponse(
  wire: TestWire,
  value: unknown,
  index: number,
) {
  // Recorded Block A Standard/medium receipt shape and token counts (control 4).
  // Provider IDs and publisher text are replaced for this fictional test.
  return Response.json({
    id: "resp_fixture_" + index,
    model: betaModel,
    service_tier: "default",
    reasoning: { effort: "medium" },
    status: "completed",
    usage: {
      input_tokens: 1298,
      input_tokens_details: {
        cached_tokens: 0,
        cache_write_tokens: 0,
        cache_write_tokens_details: { ttl_12h_tokens: 0, ttl_30m_tokens: 0 },
      },
      output_tokens: 390,
      output_tokens_details: { reasoning_tokens: 300 },
      total_tokens: 1688,
    },
    output: [
      {
        type: "message",
        content: [{ type: "output_text", text: JSON.stringify(value) }],
      },
    ],
  });
}
export function fixtureTransport(
  answer?: (w: TestWire, n: number) => unknown | Promise<unknown>,
) {
  const wires: TestWire[] = [];
  const transport: typeof fetch = async (url, opts) => {
    if (
      url !== terraEndpoint ||
      opts?.method !== "POST" ||
      opts?.redirect !== "error" ||
      (opts?.headers as Record<string, string>).authorization !==
        "Bearer test-only"
    )
      throw Error("Unexpected fixture request");
    const wire: TestWire = JSON.parse(String(opts.body));
    wires.push(wire);
    const n = wires.length;
    const value = answer
      ? await answer(wire, n)
      : wire.text.format.name === "summary"
        ? groundedAnswer(wire)
        : soundReview(wire);
    return value instanceof Response ? value : recordedResponse(wire, value, n);
  };
  return { wires, transport, key: () => "test-only" };
}
