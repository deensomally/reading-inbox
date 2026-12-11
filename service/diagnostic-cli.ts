import { existsSync } from "node:fs";
import { Catalog } from "./catalog.ts";
import {
  settings,
  readProcessingBases,
  readPublisherTerms,
  readProofs,
} from "./config.ts";
import {
  deleteDiagnostic,
  inspectDiagnostic,
  listDiagnostics,
  replayDiagnostic,
} from "./beta-diagnostics.ts";
import { PrivateBeta } from "./private-beta.ts";

process.umask(0o077);
const [action, ...args] = process.argv.slice(2);
const config = settings();
if (!existsSync(config.database))
  throw Error("No existing private service database.");
const catalog = new Catalog(config.database);
try {
  // Apply the same local publisher rules as a reader launch, including when
  // the reader is stopped. These operations perform no network requests.
  catalog.reconcileProofs(readProofs(config.directory));
  catalog.applyPublisherTerms(readPublisherTerms(config.directory));
  let output: unknown;
  if (action === "list" && !args.length) output = listDiagnostics(catalog);
  else if (
    ["inspect", "replay", "delete"].includes(action) &&
    args.length === 1 &&
    /^[1-9]\d*$/.test(args[0])
  ) {
    const id = Number(args[0]);
    if (action === "delete")
      output = { deleted: deleteDiagnostic(catalog, id) };
    else {
      const record = inspectDiagnostic(catalog, id);
      output =
        action === "inspect"
          ? record
          : { stored: record.outcome, replayed: replayDiagnostic(record) };
    }
  } else if (
    (action === "review-plan" && args.length === 2) ||
    (action === "review" &&
      args.length === 4 &&
      /^[0-9a-f]{64}$/.test(args[2]) &&
      args[3] === "--approve-once")
  ) {
    const [generation, held] = args.slice(0, 2).map(Number);
    if (![generation, held].every((id) => Number.isSafeInteger(id) && id > 0))
      throw Error(
        "Supply the retained generation ID and original held ledger ID.",
      );
    const beta = new PrivateBeta(catalog, {
      bases: readProcessingBases(config.directory),
      key: () => (action === "review" ? process.env.OPENAI_API_KEY : undefined),
    });
    output =
      action === "review-plan"
        ? beta.reviewPlan("local", generation, held)
        : await beta.reviewRetained("local", generation, held, args[2]);
  } else if (
    (action === "plan" && args.length === 3) ||
    (action === "run" && args.length === 5 && args[4] === "--approve-once")
  ) {
    const [article, revision, held, ceiling] = args;
    if (!/^[0-9a-f]{64}$/.test(revision) || !/^[1-9]\d*$/.test(held))
      throw Error("Supply the exact revision and original held ledger ID.");
    // Planning never reads a credential or dispatches.
    const beta = new PrivateBeta(catalog, {
      bases: readProcessingBases(config.directory),
      key: () => (action === "run" ? process.env.OPENAI_API_KEY : undefined),
    });
    if (action === "plan")
      output = beta.foregroundPlan("local", article, revision, Number(held));
    else {
      const result = await beta.runForeground(
        "local",
        article,
        revision,
        Number(held),
        Number(ceiling),
      );
      output = {
        status: "Reviewed Understanding is available in the reader.",
        revision: result.revision,
      };
    }
  } else
    throw Error(
      "Use list, inspect|replay|delete LEDGER_ID, plan ARTICLE REVISION HELD_ID, run ARTICLE REVISION HELD_ID MAX_USD_MICROS --approve-once, review-plan GENERATION HELD_ID, or review GENERATION HELD_ID FINGERPRINT --approve-once.",
    );
  console.log(JSON.stringify(output, null, 2));
} catch (error) {
  console.error(
    error instanceof Error ? error.message : "Local operation failed.",
  );
  process.exitCode = 1;
} finally {
  catalog.close();
}
