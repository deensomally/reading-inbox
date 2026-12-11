import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { settings } from "./config.ts";
import { Catalog } from "./catalog.ts";

// Offline operator action against a receipt from the provider's usage/billing
// records. Never guess about a dispatched request after a lost response.
export function reconcile(
  db: Catalog,
  id: number,
  micros: number,
  input: number,
  output: number,
  reference: string,
) {
  if (
    ![id, micros, input, output].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) ||
    !/^[a-zA-Z0-9_.:-]{1,128}$/.test(reference)
  )
    throw Error(
      "Provide a numeric ledger ID, actual USD micros, token counts and a receipt identifier.",
    );
  db.transaction(() => {
    const row = db.db
      .prepare(
        "SELECT u.*,r.reconciled,r.reference FROM ai_usage u JOIN ai_receipts r ON r.usage_id=u.id WHERE u.id=?",
      )
      .get(id);
    if (!row || row.state === "released")
      throw Error("Unknown billable request.");
    if (row.reconciled) {
      if (
        row.micros === micros &&
        row.input_tokens === input &&
        row.output_tokens === output &&
        row.reference === reference
      )
        return;
      throw Error("This receipt has already been reconciled.");
    }
    if (
      db.db
        .prepare(
          "SELECT 1 FROM ai_receipts WHERE reference=? AND usage_id!=? AND reconciled IS NOT NULL",
        )
        .get(reference, id)
    )
      throw Error("Receipt already attributed.");
    db.db
      .prepare(
        "UPDATE ai_usage SET micros=?,state='settled',input_tokens=?,output_tokens=? WHERE id=?",
      )
      .run(micros, input, output, id);
    db.db
      .prepare(
        "UPDATE ai_receipts SET reference=?,reconciled=? WHERE usage_id=?",
      )
      .run(reference, Date.now(), id);
    db.db
      .prepare(
        "UPDATE essence_jobs SET due=0 WHERE owner=? AND reason IN ('unsettled','budget','invalid_usage')",
      )
      .run(row.owner);
  });
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [scope, action, ...args] = process.argv.slice(2);
  if (!["evaluation", "service"].includes(scope))
    throw Error("Choose evaluation or service.");
  const config = settings(),
    file =
      scope === "service"
        ? config.database
        : join(config.directory, "evaluation", "trials.sqlite");
  if (!existsSync(file)) throw Error("No ledger exists yet.");
  const db = new Catalog(file);
  try {
    if (action === "list")
      console.table(
        db.db
          .prepare(
            "SELECT u.id,u.month,r.engine,u.state,u.micros,u.input_tokens,u.output_tokens,r.reference,r.started,r.reconciled,v.depth,v.phase,v.reason FROM ai_usage u JOIN ai_receipts r ON r.usage_id=u.id LEFT JOIN ai_validations v ON v.usage_id=u.id ORDER BY u.id DESC LIMIT 100",
          )
          .all(),
      );
    else if (action === "settle" && args.length === 5)
      reconcile(
        db,
        Number(args[0]),
        Number(args[1]),
        Number(args[2]),
        Number(args[3]),
        args[4],
      );
    else
      throw Error(
        "Use list or settle ID USD_MICROS INPUT_TOKENS OUTPUT_TOKENS RECEIPT.",
      );
  } finally {
    db.close();
  }
}
