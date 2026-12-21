import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cpus, freemem, totalmem } from "node:os";
import { performance } from "node:perf_hooks";
import { localRoot, localTransport } from "../../service/ollama.ts";
import { qwenModel } from "../../service/qwen.ts";
import { requireCheck } from "./study.ts";

const MiB = 1024 ** 2;
export const pins = {
  installed: {
    name: qwenModel,
    digest: "4310275f6cc70ead50de05572c74f4fd0abff2037fa9aeabce0358f38853a659",
    arch: "qwen35",
    sizeMiB: 2600,
  },
  stock: {
    name: "qwen3.5:4b",
    digest: "d8b0f5e9760cd1682034f292d7ef72ec46f432149be0df7574bf2d6e92e38c04",
    arch: "qwen35",
    sizeMiB: 3171,
  },
  nine: {
    name: "qwen3.5:9b",
    digest: "56671c2ab9385f9cfcb404638e32cd62d88e3501d44822208363c010179a3c90",
    arch: "qwen35",
    sizeMiB: 6248,
  },
  gemma: {
    name: "gemma4:12b",
    digest: "6114515d63c17436a7c0417d82820ac65ad643e2806c5a3c89cb62846436ed0b",
    arch: "gemma4",
    sizeMiB: 7650,
  },
} as const;
export type Model = keyof typeof pins;
export type Profile = Model | `${Model}+think`;
export function profile(id: string) {
  const [model, reason, ...extra] = id.split("+");
  requireCheck(
    Object.hasOwn(pins, model) &&
      !extra.length &&
      (reason === undefined || reason === "think"),
    "profile",
  );
  return {
    ...pins[model as Model],
    think: reason === "think",
    ctx: 16384,
    threads: 6,
  };
}
type Pin = ReturnType<typeof profile>;
type ModelInfo = {
  name?: string;
  digest?: string;
  remote_model?: string;
  remote_host?: string;
  details?: { quantization_level?: string };
  model_info?: Record<string, unknown>;
  capabilities?: string[];
  thinking?: { values?: unknown[] };
  size_vram?: number;
  size?: number;
  context_length?: number;
};
export type API = (
  route: "tags" | "ps" | "show" | "chat",
  signal: AbortSignal,
  data?: object,
) => Promise<unknown>;
export const api: API = async (route, signal, data) => {
  const response = await localTransport(localRoot + "/api/" + route, {
    method: data ? "POST" : "GET",
    signal: AbortSignal.any([
      signal,
      AbortSignal.timeout(route === "chat" ? 180000 : 10000),
    ]),
    headers: { "content-type": "application/json" },
    body: data ? JSON.stringify(data) : undefined,
  });
  requireCheck(response.ok, "ollama");
  return response.json();
};
export async function models(
  call: API,
  route: "tags" | "ps",
  signal: AbortSignal,
) {
  const answer = (await call(route, signal)) as { models: ModelInfo[] };
  requireCheck(Array.isArray(answer?.models), "metadata");
  return answer.models;
}
export function matches(pin: Pin, m: ModelInfo) {
  return (
    m?.name === pin.name &&
    m.digest === pin.digest &&
    !m.remote_host &&
    !m.remote_model
  );
}
export async function checkPin(call: API, pin: Pin, signal: AbortSignal) {
  const local = (await models(call, "tags", signal)).filter(
    (m) => m.name === pin.name,
  );
  requireCheck(local.length === 1 && matches(pin, local[0]), "pin");
  const info = (await call("show", signal, { model: pin.name })) as ModelInfo;
  const limit = info?.model_info?.[pin.arch + ".context_length"];
  requireCheck(
    info &&
      !info.remote_model &&
      !info.remote_host &&
      info.details?.quantization_level === "Q4_K_M" &&
      info.model_info?.["general.architecture"] === pin.arch &&
      typeof limit === "number" &&
      limit >= pin.ctx &&
      info.capabilities?.includes("completion"),
    "metadata",
  );
  const values = info.thinking?.values;
  requireCheck(
    values
      ? values.includes(pin.think)
      : !pin.think || info.capabilities?.includes("thinking"),
    "thinking",
  );
  return {
    limit,
    thinking: !!(values
      ? values.includes(true)
      : info.capabilities?.includes("thinking")),
  };
}

export type Sample = {
  gpu: string;
  driver: string;
  totalVRAM: number;
  usedVRAM: number;
  gpuPct: number;
  temp: number;
  totalRAM: number;
  freeRAM: number;
  cpuPct: number;
};
function clock() {
  return cpus().reduce(
    ({ idle, total }, { times: t }) => ({
      idle: idle + t.idle,
      total: total + t.idle + t.user + t.nice + t.sys + t.irq,
    }),
    { idle: 0, total: 0 },
  );
}
let previous = clock();
export async function sample(): Promise<Sample> {
  const { stdout } = await promisify(execFile)(
    "nvidia-smi.exe",
    [
      "--query-gpu=name,driver_version,memory.total,memory.used,utilization.gpu,temperature.gpu",
      "--format=csv,noheader,nounits",
    ],
    { timeout: 3500, windowsHide: true },
  );
  const cells = stdout
    .trim()
    .split(",")
    .map((s) => s.trim());
  requireCheck(cells.length === 6 && cells.every(Boolean), "telemetry");
  const [gpu, driver] = cells;
  const [totalVRAM, usedVRAM, gpuPct, temp] = cells.slice(2).map(Number);
  const current = clock(),
    elapsed = current.total - previous.total;
  const cpuPct = Math.round(
    100 * (1 - (current.idle - previous.idle) / elapsed),
  );
  previous = current;
  const stats = {
    gpu,
    driver,
    totalVRAM,
    usedVRAM,
    gpuPct,
    temp,
    cpuPct,
    totalRAM: Math.floor(totalmem() / MiB),
    freeRAM: Math.floor(freemem() / MiB),
  };
  validate(stats);
  return stats;
}
function validate(s: Sample) {
  requireCheck(
    [
      s.totalVRAM,
      s.usedVRAM,
      s.gpuPct,
      s.temp,
      s.cpuPct,
      s.totalRAM,
      s.freeRAM,
    ].every((n) => Number.isFinite(n) && n >= 0) &&
      s.cpuPct <= 100 &&
      s.gpuPct <= 100 &&
      s.temp > 0 &&
      s.usedVRAM <= s.totalVRAM &&
      s.freeRAM <= s.totalRAM &&
      s.totalVRAM > 0,
    "telemetry",
  );
}
export function safe(s: Sample, start = false, coldMiB = 0) {
  validate(s);
  requireCheck(s.temp < (start ? 77 : 83), "temperature");
  requireCheck(
    s.freeRAM >= (start ? 3072 : 2048) &&
      (!start ||
        !coldMiB ||
        s.freeRAM + s.totalVRAM - s.usedVRAM >= coldMiB + 4096),
    "memory",
  );
}
export function peaks(samples: Sample[]) {
  return {
    samples: samples.length,
    maxC: Math.max(...samples.map((s) => s.temp)),
    minFreeMiB: Math.min(...samples.map((s) => s.freeRAM)),
    maxUsedMiB: Math.max(...samples.map((s) => s.totalRAM - s.freeRAM)),
    maxUsedVRAMMiB: Math.max(...samples.map((s) => s.usedVRAM)),
    maxCPU: Math.max(...samples.map((s) => s.cpuPct)),
    maxGPU: Math.max(...samples.map((s) => s.gpuPct)),
  };
}

// Only one poll in flight. A stalled reader is unsafe, even during prefill.
export async function guarded<T>(
  read: () => Promise<Sample>,
  signal: AbortSignal,
  coldMiB: number,
  work: (s: AbortSignal) => Promise<T>,
  interval = 1500,
) {
  const controller = new AbortController(),
    active = AbortSignal.any([controller.signal, signal]);
  const samples: Sample[] = [];
  let fault: unknown;
  async function measure(start = false) {
    const s = await read();
    safe(s, start, coldMiB);
    samples.push(s);
  }
  await measure(true);
  let pending: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (!pending)
      pending = measure()
        .catch((err) => {
          fault = err;
          controller.abort();
        })
        .finally(() => {
          pending = undefined;
        });
  }, interval);
  try {
    active.throwIfAborted();
    const value = await work(active);
    clearInterval(timer);
    await pending;
    await measure();
    active.throwIfAborted();
    return { value, peak: peaks(samples) };
  } catch (err) {
    throw fault ?? err;
  } finally {
    clearInterval(timer);
    controller.abort();
  }
}

export type Prompt = { system: string; data: object; format: object };
export function requestBody(p: Pin, job: Prompt) {
  const messages = [
    {
      role: "system",
      content: job.system + "\nResponse schema " + JSON.stringify(job.format),
    },
    { role: "user", content: JSON.stringify(job.data) },
  ];
  if (Buffer.byteLength(JSON.stringify(messages)) > 40000) return;
  return {
    model: p.name,
    messages,
    format: job.format,
    think: p.think,
    stream: false,
    keep_alive: "30s",
    truncate: false,
    options: {
      temperature: 0,
      seed: 52,
      num_ctx: p.ctx,
      num_thread: p.threads,
      num_predict: p.think ? 3072 : 1024,
    },
  };
}
type Reply = {
  model: string;
  done: boolean;
  done_reason: string;
  truncated?: boolean;
  prompt_eval_count: number;
  eval_count: number;
  load_duration: number;
  message: { content: string; thinking?: string };
};
export function unpack(pin: Pin, outputLimit: number, reply: Reply) {
  requireCheck(reply?.model === pin.name && reply.done === true, "response");
  requireCheck(
    Number.isSafeInteger(reply.prompt_eval_count) &&
      reply.prompt_eval_count > 0 &&
      typeof reply.message?.content === "string" &&
      (reply.message.thinking === undefined ||
        typeof reply.message.thinking === "string") &&
      Number.isSafeInteger(reply.eval_count) &&
      reply.eval_count > 0 &&
      reply.eval_count <= outputLimit &&
      Number.isFinite(reply.load_duration) &&
      reply.load_duration >= 0,
    "response",
  );
  const thinking = !!reply.message.thinking?.trim();
  requireCheck(thinking === pin.think, "thinking");
  if (
    reply.truncated === true ||
    reply.prompt_eval_count + outputLimit >= pin.ctx
  )
    return { error: "context" };
  if (reply.done_reason !== "stop") return { error: "incomplete" };
  try {
    return { raw: JSON.parse(reply.message.content) as unknown };
  } catch {
    return { error: "json" };
  }
}

export type Stat = {
  cold: boolean;
  elapsedMs: number;
  loadMs: number;
  input: number;
  output: number;
  thinking: boolean;
  resident: number;
  vram: number;
  peak: ReturnType<typeof peaks>;
};
export type Answer = { error?: string; raw?: unknown; stat?: Stat };
export type Infer = (
  id: Profile,
  job: Prompt,
  reserve: () => void,
) => Promise<Answer>;
export function instrument(
  signal: AbortSignal,
  call: API = api,
  measure = sample,
): Infer {
  let previous: Pin | undefined;
  return async (id, job, reserve) => {
    const pin = profile(id);
    const body = requestBody(pin, job);
    if (!body) return { error: "context" };
    await checkPin(call, pin, signal);
    const running = await models(call, "ps", signal);
    const cold = !running.length;
    if (
      !cold &&
      running.length === 1 &&
      previous &&
      previous.digest !== pin.digest &&
      matches(previous, running[0])
    )
      throw Error("slice");
    requireCheck(
      cold ||
        (previous?.digest === pin.digest &&
          running.length === 1 &&
          matches(pin, running[0]) &&
          running[0].context_length === pin.ctx),
      "busy",
    );
    const { value, peak } = await guarded(
      measure,
      signal,
      cold ? pin.sizeMiB : 0,
      async (active) => {
        reserve();
        const start = performance.now();
        const reply = (await call("chat", active, body)) as Reply;
        const elapsedMs = Math.round(performance.now() - start);
        const result = unpack(pin, body.options.num_predict, reply);
        const loaded = await models(call, "ps", active),
          m = loaded[0];
        requireCheck(
          loaded.length === 1 &&
            matches(pin, m) &&
            m.context_length === pin.ctx &&
            typeof m.size === "number" &&
            m.size > 0 &&
            typeof m.size_vram === "number" &&
            m.size_vram >= 0 &&
            m.size_vram <= m.size,
          "residency",
        );
        return {
          ...result,
          stat: {
            cold,
            elapsedMs,
            loadMs: reply.load_duration / 1e6,
            input: reply.prompt_eval_count,
            output: reply.eval_count,
            thinking: !!reply.message?.thinking?.trim(),
            resident: m.size,
            vram: m.size_vram,
          },
        };
      },
    );
    previous = pin;
    return { ...value, stat: { ...value.stat, peak } };
  };
}
