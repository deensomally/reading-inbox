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
const proofs = readProofs(config.directory);
const catalog = new Catalog(config.database);
catalog.reconcileProofs(proofs);
const { app, poller } = feedApp(catalog, {
  proofs,
  hybrid: role
    ? { role, host: host!, owner: process.env.READING_BOX_PROFILE ?? "local" }
    : undefined,
  tailnet,
  passagesOnly,
  localQwen: localQwen ? {} : undefined,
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
});
try {
  await app.listen({ host: "127.0.0.1", port: config.port });
  if (role !== "laptop") poller.start();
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
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, () => {
      void app.close();
    });
} catch (err) {
  await app.close();
  throw err;
}
