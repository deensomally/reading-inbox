// Explicit Windows acceptance command only. No database or remote providers.
import { localReading, qwenModel } from "./qwen.ts";
import { localRoot, localTransport } from "./ollama.ts";
import { FeedError } from "./types.ts";
import { summaryDepths } from "../shared/summary.ts";
import type { ReviewEdition } from "./claim-review.ts";

const sample: ReviewEdition = {
  id: "fictional",
  revision: "test",
  title: "An extra day at the repair workshop",
  publication: "Fictional town journal",
  author: "June Lake",
  coverage: "complete",
  permissions: { display: true, retain: true, summarise: true },
  paragraphs: [
    "The town library will open its volunteer repair workshop on Thursday evenings for a three-month trial. Organisers hope this will help residents who work on Saturdays.",
    "At the Saturday workshops volunteers help visitors mend clothes and fix small electrical appliances. Visitors bring the parts and do the work alongside a volunteer.",
    "The library tried one evening session in March. Twelve residents came, including six who had never used a Saturday session. The library did not ask why they came.",
    "The organisers say that one session cannot establish whether demand will last. The Thursday workshop will use a donated room and borrowed tools, so the library has no estimate of long-term costs.",
    "At the end of the trial the library will compare attendance and successful repairs across both days. Continuing the evening sessions would also depend on having enough volunteers.",
  ],
};
if (!process.argv.includes("--fictional-local-only"))
  throw Error("Use the explicit local timing command.");
for (const depth of [...summaryDepths, "essence"] as const) {
  const stats: {
    loadMs: number;
    input: number;
    output: number;
    evalMs: number;
  }[] = [];
  const loaded = await localTransport(localRoot + "/api/ps", {
    signal: AbortSignal.timeout(5000),
  })
    .then((r) => r.json())
    .then((v) =>
      Array.isArray(v.models)
        ? v.models.some((m: { name: string }) => m.name === qwenModel)
        : null,
    )
    .catch(() => null);
  const start = performance.now();
  let status = "accepted";
  try {
    await localReading(sample, depth, {
      guard: () => {},
      signal: AbortSignal.timeout(180000),
      transport: async (input, init) => {
        const res = await localTransport(input, init);
        if (res.ok && String(input) === localRoot + "/api/chat") {
          const data = await res.clone().json();
          stats.push({
            loadMs: Math.round(data.load_duration / 1e6),
            input: data.prompt_eval_count,
            output: data.eval_count,
            evalMs: Math.round(data.eval_duration / 1e6),
          });
        }
        return res;
      },
    });
  } catch (e) {
    status = e instanceof FeedError ? e.code : "rejected or interrupted";
  }
  console.log(
    JSON.stringify({
      depth,
      alreadyLoaded: loaded,
      status,
      elapsedMs: Math.round(performance.now() - start),
      calls: stats,
    }),
  );
  if (status === "provider_setup" || status === "provider_timeout") break;
}
