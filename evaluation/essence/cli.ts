import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { digest } from "../../service/types.ts";
import { check, run, assess, version } from "./runner.ts";
import { history } from "./history.ts";
import type { Fixture } from "./study.ts";

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "history") return history();
  const cases: Fixture[] = JSON.parse(
    readFileSync(new URL("cases.json", import.meta.url), "utf8"),
  );
  // Only independently curated fiction is allowed into the local model.
  if (
    digest(JSON.stringify(cases)) !==
    "e71d582c4f58b08c50438135ea5987853058b634d1363e9a48082c1f9f495c09"
  )
    throw Error("Wrong corpus");
  const dir = join(
    process.env.LOCALAPPDATA || join(homedir(), ".local", "share"),
    "Reading Box",
    version,
  );
  if (args.length === 1) {
    if (args[0] === "check") return check(cases);
    if (args[0] === "blind" || args[0] === "report")
      return assess(cases, dir, args[0]);
  }
  if (args.length === 2 && args[0] === "run" && args[1] === "--local-only")
    return run(cases, dir);
  throw Error("Unknown command");
}
try {
  console.log(JSON.stringify(await main(), null, 2));
} catch {
  // Never print exception messages, paths, source text, model replies or data.
  console.error(
    "Essence study stopped. Check the command, model pin, private run folder and completed pairs. See docs/ESSENCE_STUDY.md. Do not redispatch an interrupted trial.",
  );
  process.exitCode = 1;
}
