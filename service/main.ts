import { join } from "node:path";
import { descriptionScope } from "./description-inbox.ts";
import { acquireInstance, confirmSupervisor } from "./instance.ts";
import { mkdirSync } from "node:fs";
import { Catalog } from "./catalog.ts";
import { feedApp } from "./app.ts";
import {
  readProcessingBases,
  readProofs,
  readPublisherTerms,
  settings,
} from "./config.ts";

import { operatingProviders } from "./model-providers.ts";
import { onDemandOllama } from "./ollama.ts";
import { privateReader, tailnetConfig } from "./tailnet.ts";
import { readerLaunchPath } from "../shared/reader-launch.ts";

// The normal reader and its standalone collector share the same local route.
// Previously configured providers require an explicit, separate launch.
const modes = [
  "--local-qwen",
  "--private-beta",
  "--passages",
  "--configured-models",
].filter((flag) => process.argv.includes(flag));
if (modes.length > 1) throw Error("Select one reading mode.");
const mode = modes[0] ?? "--local-qwen";
const localQwen = mode === "--local-qwen";
const passagesOnly = mode === "--passages";
const beta = mode === "--private-beta";
const tailnet = tailnetConfig(
  process.env,
  localQwen && process.argv.includes("--reader"),
);
const role = process.env.READING_BOX_HYBRID;
if (role !== undefined && role !== "home" && role !== "laptop")
  throw Error("Choose home or laptop.");
const host =
  role === "laptop" ? process.env.READING_BOX_HOME_HOST : tailnet?.host;
if (
  role &&
  (!localQwen ||
    !host ||
    !process.argv.includes("--reader") ||
    (role === "laptop" && tailnet))
)
  throw Error(
    "Use the local Qwen reader, private Serve on home only, and the exact home hostname.",
  );
if (role === "laptop")
  tailnetConfig(
    { READING_BOX_TAILNET_HOST: host, READING_BOX_TAILNET_LOGIN: "check" },
    true,
  );
const config = settings();
process.umask(0o077);
mkdirSync(config.directory, { recursive: true, mode: 0o700 });
const release = acquireInstance(
  join(config.directory, "collector.lock.sqlite"),
);
if (!release) throw Error("This library already has a collector.");
process.once("exit", release);
const supervised = process.argv.includes("--supervised");
if (supervised && !(await confirmSupervisor())) process.exit(1);
const proofs = readProofs(config.directory);
const catalog = new Catalog(config.database);
catalog.reconcileProofs(proofs);
const { app, poller } = feedApp(catalog, {
  gmailDirectory: role === "home" && localQwen ? config.directory : undefined,
  proofs,
  descriptionRequest:
    role === "home" && localQwen
      ? descriptionScope(config.directory)
      : undefined,
  hybrid: role
    ? { role, host: host!, owner: process.env.READING_BOX_PROFILE ?? "local" }
    : undefined,
  tailnet,
  passagesOnly,
  localQwen: localQwen
    ? {
        transport:
          supervised && role && process.platform === "win32"
            ? onDemandOllama(() => {
                if (process.connected) process.send?.("ollama", () => {});
              })
            : undefined,
      }
    : undefined,
  privateBeta: beta
    ? { bases: readProcessingBases(config.directory) }
    : undefined,
  ai:
    mode !== "--configured-models"
      ? undefined
      : {
          ...(await operatingProviders(config.directory)),
          bases: readProcessingBases(config.directory),
        },
  terms: readPublisherTerms(config.directory),
});
let reader: import("vite").PreviewServer | undefined;
app.addHook("onClose", async () => {
  await reader?.close();
  if (process.connected) process.disconnect();
});
try {
  await app.listen({ host: "127.0.0.1", port: config.port });

  console.log(
    "Reading Box feed service is running at http://127.0.0.1:" + config.port,
  );
  console.log("Database: " + config.database);
  if (localQwen)
    console.log(
      "Reading mode: experimental local Qwen. No paid providers. Manage local previews in the paired reader.",
    );
  if (beta)
    console.log(
      "Reading mode: personal AI beta. Manage paid activation in the paired reader.",
    );
  if (passagesOnly)
    console.log("Reading mode: attributed publisher passages and Original.");
  console.log(
    role === "laptop"
      ? "Laptop reader. Local generation and refresh on demand. Keep running to sync. Press Ctrl+C to stop."
      : "Keep this terminal running to poll while the reader is closed. Press Ctrl+C to stop.",
  );
  if (process.argv.includes("--reader")) {
    const port = Number(process.env.READING_BOX_READER_PORT ?? 4173);
    reader = await (
      await import("vite")
    ).preview({
      plugins: tailnet ? [privateReader(tailnet)] : [],
      preview: {
        host: "127.0.0.1",
        port,
        strictPort: true,
        ...(tailnet && { allowedHosts: [tailnet.host], cors: false }),
      },
    });
    if (tailnet)
      console.log(
        "Private access configured. Serve only the reader port through Tailscale Serve. Use npm.cmd run feeds -- pair-laptop for the HTTPS browser.",
      );
    console.log(
      "Open Reading Box at http://localhost:" + port + readerLaunchPath,
    );
    console.log(
      "In a second terminal, run npm.cmd run feeds -- pair for a one-time browser code.",
    );
  }
  let closing = false;
  const shutdown = () => {
    if (!closing) {
      closing = true;
      void app.close();
    }
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, shutdown);
  if (supervised || process.send) {
    // Only the parent that launched this process owns the control channel.
    // A supervisor crash must never orphan the collector.
    process.on("message", (message) => {
      if (message === "stop") shutdown();
    });
    process.once("disconnect", shutdown);
    if (process.connected)
      process.send?.("ready", (error: Error | null) => {
        if (error) shutdown();
      });
    else shutdown();
  }
  if (!closing && role !== "laptop") poller.start();
} catch (err) {
  await app.close();
  throw err;
}
