import type { Catalog } from "./catalog.ts";
import { FeedError } from "./types.ts";

export const usageMonth = (now: number) =>
  new Date(now).toISOString().slice(0, 7);

export interface UsageReceipt {
  reference?: string;
  inputTokens: number;
  outputTokens: number;
  micros: number;
}

interface Reservation {
  owner: string;
  key: string;
  engine: string;
  location: "local" | "external";
  now: number;
  maximum: number;
  installationCap: number;
  personalCap: number;
  lifetime?: boolean;
  paidBeta?: boolean;
}
// The keyless preflight and the actual reservation must count the same holds.
export function checkBudget(catalog: Catalog, request: Reservation) {
  const { db } = catalog;
  const { owner, now, maximum } = request;
  const month = usageMonth(now);
  const period = request.lifetime
    ? "1"
    : request.paidBeta
      ? "(month=? OR state='reserved')"
      : "month=?";
  const receipts = request.paidBeta
    ? " JOIN ai_receipts r ON r.usage_id=u.id AND r.location='external'"
    : "";
  const totals = db
    .prepare(
      `SELECT sum(micros) total,sum(CASE WHEN owner=? THEN micros ELSE 0 END) personal FROM ai_usage u${receipts} WHERE ${period}`,
    )
    .get(owner, ...(request.lifetime ? [] : [month]))!;
  if (
    maximum > 0 &&
    (Number(totals.total) + maximum > request.installationCap * 10000 ||
      Number(totals.personal) + maximum > request.personalCap * 10000)
  ) {
    throw new FeedError(
      "budget",
      "The monthly limit has no room for this request. Cached depths and Original are available.",
      409,
    );
  }
  return month;
}

// Call inside the same IMMEDIATE transaction as the edition/consent and duplicate checks.
export function reserveUsage(catalog: Catalog, request: Reservation) {
  const month = checkBudget(catalog, request);
  const { db } = catalog;
  const { owner, key, engine, location, now, maximum } = request;
  const id = db
    .prepare(
      "INSERT INTO ai_usage(key,owner,month,state,micros) VALUES(?,?,?,'reserved',?)",
    )
    .run(key, owner, month, maximum).lastInsertRowid;
  db.prepare(
    "INSERT INTO ai_receipts(usage_id,engine,location,started) VALUES(?,?,?,?)",
  ).run(id, engine, location, now);
  return id;
}

export function settleUsage(
  catalog: Catalog,
  id: number | bigint,
  receipt: UsageReceipt,
) {
  catalog.db
    .prepare(
      "UPDATE ai_usage SET state='settled',micros=?,input_tokens=?,output_tokens=? WHERE id=?",
    )
    .run(receipt.micros, receipt.inputTokens, receipt.outputTokens, id);
  if (receipt.reference)
    catalog.db
      .prepare("UPDATE ai_receipts SET reference=? WHERE usage_id=?")
      .run(receipt.reference, id);
}
