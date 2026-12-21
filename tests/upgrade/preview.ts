import type { BetaOptions } from "../../service/private-beta.ts";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { build, preview } from "vite";
import { ownerPreview } from "../owner/preview.ts";

// Build the released readers from their merged revisions, with the original adapters and schemas.
const phaseOne = "0910f13a9e80b91e452b73ba34be450566f1aae7";

const milestoneThree = "978e64468d56525a76bf1a9aade3a36ebdfc63a0";

const milestoneFive = "2583841653c37d3549753d7e567cf0fc3ab061ac";
const editions = {
  phase1: phaseOne,
  hybrid: "f36bfbd0ac2f887bd33a48e9ec2484bb920910d5",
  readingFirst: "05c7f1f575a034c848b75db101c3c7c2b5e2a4ec",
  milestone3: milestoneThree,
  milestone9: "2123f3b0401baf99b18ab41b55e2ddd97389eb7f",
  milestone8: "9a62cd7debbb5be00e6e2164273ba2d0e8ee48cd",
  milestone5: milestoneFive,
  milestone7b: "5b5f31a0312d83eeb1a4d77de5b30cec43774cae",
  milestone7: "16d3007d9db59af0a73e78897a640aa56cd3f06a",
  milestone6: "829ad89c0ade5d6ede4ecda7983b310b8f0486c8",
};
type Edition = keyof typeof editions;
const serviceEditions = new Set<Edition>([
  "hybrid",
  "readingFirst",
  "milestone7",
  "milestone7b",
  "milestone8",
  "milestone9",
]);
export function extractRelease(
  previous: Edition,
  directory: string,
  paths: string[],
) {
  const archive = execFileSync(
    "git",
    ["archive", editions[previous], ...paths],
    { maxBuffer: 8 * 1024 * 1024 },
  );
  execFileSync("tar", ["-xf", "-", "-C", directory], { input: archive });
}

async function readerEditions(previous: Edition) {
  const withService = serviceEditions.has(previous);
  const multiPage = withService || previous === "milestone6";
  const parent = resolve("playwright-report");
  await mkdir(parent, { recursive: true });
  const workspace = await mkdtemp(join(parent, "upgrade-"));
  const legacy = join(workspace, previous);
  const site = join(workspace, "site");
  const publish = (edition: "previous" | "current") =>
    cp(edition === "previous" ? join(legacy, "dist") : resolve("dist"), site, {
      recursive: true,
    });
  try {
    await mkdir(legacy);
    extractRelease(previous, legacy, [
      ...(previous !== "phase1" ? ["shared"] : []),
      ...(multiPage ? ["api"] : []),
      ...(withService ? ["service"] : []),
      "src",
      "public",
      "package.json",
      "index.html",
      "vite.config.ts",
    ]);
    // Released multi-page configurations resolve HTML entry points from cwd.
    if (multiPage)
      execFileSync(
        process.execPath,
        [
          resolve("node_modules/vite/bin/vite.js"),
          "build",
          ...(previous === "milestone9" ? ["--mode", "passages"] : []),
          "--logLevel",
          "error",
        ],
        { cwd: legacy },
      );
    else await build({ root: legacy, logLevel: "error" });
    await publish("previous");
    return {
      site,
      legacy,
      publish,
      close: () => rm(workspace, { recursive: true, force: true }),
    };
  } catch (err) {
    await rm(workspace, { recursive: true, force: true });
    throw err;
  }
}

export async function upgradePreview() {
  const files = await readerEditions("phase1");
  try {
    const server = await preview({
      configFile: false,
      root: files.site,
      build: { outDir: files.site },
      preview: {
        host: "127.0.0.1",
        port: 0,
        strictPort: true,
        headers: { "Cache-Control": "no-cache" },
      },
      logLevel: "silent",
    });
    const address = server.httpServer.address();
    if (!address || typeof address === "string")
      throw new Error("Upgrade preview needs a loopback port");
    return {
      port: address.port,
      url: "http://127.0.0.1:" + address.port,
      publish: files.publish,
      async close() {
        await server.close();
        await files.close();
      },
    };
  } catch (err) {
    await files.close();
    throw err;
  }
}

export async function subscriptionUpgradePreview(
  previous:
    | "hybrid"
    | "readingFirst"
    | "milestone3"
    | "milestone5"
    | "milestone6"
    | "milestone7"
    | "milestone7b"
    | "milestone9"
    | "milestone8" = "milestone3",
  devices?: Parameters<typeof ownerPreview>[4],
) {
  const files = await readerEditions(previous);
  try {
    const service = await ownerPreview(
      false,
      files.site,
      serviceEditions.has(previous) ? files.legacy : undefined,
      previous === "milestone9",
      devices,
    );
    return {
      ...service,
      publishCurrent: async (advanceClock = false, beta?: BetaOptions) => {
        await files.publish("current");
        if (serviceEditions.has(previous))
          await service.upgradeService(advanceClock, false, beta, devices);
      },
      publishPrevious: () => files.publish("previous"),
      async close() {
        await service.close();
        await files.close();
      },
    };
  } catch (err) {
    await files.close();
    throw err;
  }
}
