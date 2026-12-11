import { afterEach, expect, it, vi } from "vitest";
import { dispatchTerra, draftEnvelope } from "../service/terra.ts";
import { summaryInput } from "../service/summary-provider.ts";
import {
  groundedAnswer,
  recordedResponse,
  source,
} from "./ai/terra-fixture.ts";
import type { Depth } from "../shared/summary.ts";
const encoder = new TextEncoder();
function stream(depth: Depth) {
  const request = draftEnvelope({
    ...summaryInput(source, depth, "complete"),
    personalBeta: true,
  });
  let control!: ReadableStreamDefaultController<Uint8Array>;
  const run = dispatchTerra(
    request,
    "test-only",
    async (_url, opts) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            control = c;
            opts?.signal?.addEventListener(
              "abort",
              () => c.error(opts.signal?.reason),
              { once: true },
            );
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      ),
  );
  const send = (s: string) => control.enqueue(encoder.encode(s));
  return { run, request, send, close: () => control.close() };
}
afterEach(() => vi.useRealTimers());

it("accepts a slowly progressing final receipt across chunks past 55 seconds without exposing deltas", async () => {
  vi.useFakeTimers();
  const { run, request, send } = stream("understanding");
  const wire = JSON.parse(request.wire);
  expect(wire.stream).toBe(true);
  const answer = groundedAnswer(wire);
  const receipt = await recordedResponse(wire, answer, 1).json();
  await vi.advanceTimersByTimeAsync(60000);
  send(
    'event: response.output_text.delta\r\ndata: {"type":"response.output_text.delta","delta":"unreviewed"}\r\n\r\n',
  );
  await vi.advanceTimersByTimeAsync(35000);
  const event = JSON.stringify({
    type: "response.completed",
    response: receipt,
  });
  send("data: " + event.slice(0, 47));
  send(event.slice(47) + "\r\n\r\n");
  await expect(run).resolves.toMatchObject({
    value: answer,
    receipt: { inputTokens: 1298, outputTokens: 390 },
  });
});

it("maintains an absolute deadline and ignores comment heartbeats for idle timing", async () => {
  vi.useFakeTimers();
  const idle = stream("brief");
  const idleResult = expect(idle.run).rejects.toMatchObject({
    code: "unsettled",
    diagnostic: "provider_idle_timeout",
  });
  await vi.advanceTimersByTimeAsync(30000);
  idle.send(": heartbeat\n\n");
  await vi.advanceTimersByTimeAsync(25000);
  await idleResult;
  const total = stream("understanding");
  const totalResult = expect(total.run).rejects.toMatchObject({
    code: "unsettled",
    diagnostic: "provider_total_timeout",
  });
  for (let n = 0; n < 2; n++) {
    await vi.advanceTimersByTimeAsync(45000);
    total.send('data: {"type":"response.in_progress"}\n\n');
  }
  await vi.advanceTimersByTimeAsync(30000);
  await totalResult;
});

it("holds an ended stream with text but no receipt, and reconciles a terminal incomplete receipt", async () => {
  const lost = stream("brief");
  lost.send(
    'data: {"type":"response.output_text.done","text":"unreviewed"}\n\n',
  );
  lost.close();
  await expect(lost.run).rejects.toMatchObject({
    code: "unsettled",
    diagnostic: "provider_stream_ended",
  });
  const partial = stream("brief");
  const json = await recordedResponse(
    JSON.parse(partial.request.wire),
    {},
    1,
  ).json();
  partial.send(
    "data: " +
      JSON.stringify({
        type: "response.incomplete",
        response: {
          ...json,
          status: "incomplete",
          incomplete_details: { reason: "max_output_tokens" },
        },
      }) +
      "\n\n",
  );
  await expect(partial.run).resolves.toMatchObject({
    diagnostic: "output_limit",
    receipt: { outputTokens: 390 },
  });
});

it("settles a failed terminal response only when a valid usage receipt is present", async () => {
  const failed = stream("understanding");
  const receipt = await recordedResponse(
    JSON.parse(failed.request.wire),
    {},
    1,
  ).json();
  failed.send(
    "data: " +
      JSON.stringify({
        type: "response.failed",
        response: { ...receipt, status: "failed", output: [] },
      }) +
      "\n\n",
  );
  await expect(failed.run).resolves.toMatchObject({
    diagnostic: "incomplete",
    receipt: { outputTokens: 390 },
  });
  const unknown = stream("brief");
  unknown.send(
    'data: {"type":"response.failed","response":{"status":"failed"}}\n\n',
  );
  await expect(unknown.run).rejects.toMatchObject({
    code: "unsettled",
    diagnostic: "provider_stream_failed",
  });
  const mismatch = stream("brief");
  mismatch.send(
    "data: " +
      JSON.stringify({ type: "response.incomplete", response: receipt }) +
      "\n\n",
  );
  await expect(mismatch.run).rejects.toMatchObject({
    code: "unsettled",
    diagnostic: "provider_stream_invalid",
  });
});
