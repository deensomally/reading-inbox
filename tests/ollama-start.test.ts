import { expect, it, vi } from "vitest";
import { localRoot, onDemandOllama } from "../service/ollama.ts";

vi.mock("node:timers/promises", () => ({
  setTimeout: vi.fn().mockResolvedValue(undefined),
}));

const tags = localRoot + "/api/tags";
const refused = Object.assign(new Error("refused"), { code: "ECONNREFUSED" });

it("asks once for Ollama after a refused metadata read and reuses a running server", async () => {
  const start = vi.fn();
  const get = vi
    .fn<typeof fetch>()
    .mockRejectedValueOnce(refused)
    .mockRejectedValueOnce(refused)
    .mockResolvedValue(new Response("{}"));
  const read = onDemandOllama(start, get);
  expect((await read(tags)).ok).toBe(true);
  expect((await read(tags)).ok).toBe(true);
  expect(start).toHaveBeenCalledTimes(1);
  expect(get).toHaveBeenCalledTimes(4);
  expect(get.mock.calls.every(([url]) => url === tags)).toBe(true);
});

it("never launches on a rejected preflight, another host or a failed model call", async () => {
  const start = vi.fn();
  const get = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response("", { status: 503 }))
    .mockRejectedValueOnce(new Error("timeout"))
    .mockRejectedValue(refused);
  const read = onDemandOllama(start, get);
  expect((await read(tags)).status).toBe(503);
  await expect(read(tags)).rejects.toThrow("timeout");
  await expect(read("http://example.test/api/tags")).rejects.toBe(refused);
  await expect(read(localRoot + "/api/chat", { method: "POST" })).rejects.toBe(
    refused,
  );
  await expect(read(tags, { method: "POST" })).rejects.toBe(refused);
  expect(get).toHaveBeenCalledTimes(5);
  expect(start).not.toHaveBeenCalled();
});

it("respects cancellation and bounds the wait when the executable is missing", async () => {
  const start = vi.fn();
  const get = vi.fn<typeof fetch>().mockRejectedValue(refused);
  const read = onDemandOllama(start, get);
  await expect(read(tags, { signal: AbortSignal.abort() })).rejects.toThrow();
  expect(start).not.toHaveBeenCalled();
  await expect(read(tags)).rejects.toBe(refused);
  expect(start).toHaveBeenCalledTimes(1);
  expect(get).toHaveBeenCalledTimes(33);
});
