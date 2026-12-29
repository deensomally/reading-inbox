import { extractPrefix } from "../shared/summary.ts";
import { originUpgrade } from "./arrival-upgrade.ts";
import type { DatabaseSync } from "node:sqlite";
import { setImmediate as yieldToReader } from "node:timers/promises";
import { readableEdition } from "../shared/edition.ts";
import type { PreparationStatus } from "../shared/preparation.ts";
import { EssenceEditions, exclusion, otherRoute } from "./essence-edition.ts";
import {
  day,
  latestInbox,
  remaining,
  attemptLimit,
  plan,
  scheduled,
  stopped,
  tableExists,
  used,
} from "./preparation-store.ts";

const date = (delta: number) =>
  new Date(delta * 86400000).toISOString().slice(0, 10);
function measurements(db: DatabaseSync, owner: string) {
  if (!tableExists(db, "preparation_samples")) return;
  const row = db
    .prepare(
      `SELECT count(*) n, sum(generate+review+shorten) total, sum(generate) gen,
    sum(review) reviews, sum(shorten) edits, count(*) FILTER(WHERE outcome='accepted') successes,
    count(*) FILTER(WHERE review>0) checked, count(*) FILTER(WHERE shorten>0) shortened,
    count(*) FILTER(WHERE review>0 AND outcome IN ('accepted','unsupported_claim','invalid_review')) reviewed,
    avg(generate+shorten+review) FILTER(WHERE review>0 AND outcome IN ('accepted','unsupported_claim','invalid_review')) reviewed_ms
    FROM preparation_samples WHERE owner=? AND outcome!='foreground'`,
    )
    .get(owner)!;
  const n = Number(row.n),
    successes = Number(row.successes);
  if (!n) return;
  return {
    attempts: n,
    accepted: successes,
    // Count every failure in active time, but five quick offline probes
    // are not evidence of what it costs to finish an actual source review.
    reviewed: Number(row.reviewed),
    estimateMs:
      Number(row.reviewed) >= 5 ? Math.round(Number(row.reviewed_ms)) : null,
    meanAttemptMs: Math.round(Number(row.total) / n),
    meanGenerationMs: Math.round(Number(row.gen) / n),
    meanReviewMs: row.checked
      ? Math.round(Number(row.reviews) / Number(row.checked))
      : null,
    meanShortenMs: row.shortened
      ? Math.round(Number(row.edits) / Number(row.shortened))
      : null,
    acceptedPerActiveHour: row.total
      ? Math.round(((successes * 3600000) / Number(row.total)) * 10) / 10
      : null,
  };
}
type Detail = {
  match: number;
  reason: string;
  eligible: boolean;
  disposition?: string;
  attempts: number;
};

// This path deliberately accepts a raw read-only connection. It never opens
// Catalog (which migrates), instantiates a provider or writes a queue row.
export async function essenceInventory(
  db: DatabaseSync,
  owner: string,
  now: number,
  titles: string[] = [],
) {
  const { options, enabled, freshAfter } = plan(db, owner);
  const installation = db
    .prepare("SELECT value FROM settings WHERE name='hybrid-installation'")
    .get();
  const laptop =
    !!installation && JSON.parse(String(installation.value)).role === "laptop";
  const measured = measurements(db, owner);
  const spentMs = tableExists(db, "preparation_days") ? used(db, now) : 0;
  const status: PreparationStatus = {
    role: laptop ? "laptop" : "home",
    enabled,
    options,
    inWindow: scheduled(options, now),
    spentMs,
    remainingMs: remaining(options, spentMs),
    samples: measured?.attempts ?? 0,
    total: 0,
    readable: 0,
    accepted: 0,
    eligible: 0,
    eligibleMissing: 0,
    queued: 0,
    processing: 0,
    failed: 0,
    excluded: {
      permission: 0,
      withdrawn: 0,
      length: 0,
      evidence: 0,
      missing: 0,
      technical: 0,
    },
  };
  const latest = new Set(
    !laptop && tableExists(db, "essence_jobs")
      ? db
          .prepare(latestInbox(db))
          .all(owner)
          .map((r) => String(r.article_id))
      : [],
  );
  const failures = tableExists(db, "continuous_failures")
    ? db.prepare(
        "SELECT 1 FROM continuous_failures WHERE article_id=? AND change_seq=?",
      )
    : undefined;
  if (!laptop) status.latest = { total: latest.size, ready: 0, extracts: 0 };
  const upgrade = originUpgrade(db);
  const entries = db
    .prepare(
      `SELECT a.id,a.first_seen,f.active,
    o.initial,o.fresh_seq
    FROM articles a JOIN feeds f ON a.feed_id=f.id JOIN ${upgrade ? "(" + upgrade + ")" : "article_origins"} o ON o.article_id=a.id WHERE f.owner=?`,
    )
    .all(owner);
  const pending = tableExists(db, "preparation_window")
    ? db.prepare(
        "SELECT 1 FROM preparation_window WHERE owner=? AND article_id=? AND change_seq=? AND expires>? LIMIT 1",
      )
    : undefined;
  const explicit = new Set(
    tableExists(db, "manual_editions")
      ? db
          .prepare(
            "SELECT m.article_id FROM manual_editions m JOIN essence_jobs j ON j.article_id=m.article_id AND j.change_seq=m.change_seq AND j.owner=m.owner WHERE m.owner=? AND m.outcome IS NULL",
          )
          .all(owner)
          .map((r) => r.article_id)
      : [],
  );
  const editions = new EssenceEditions(db);
  const daily = new Map<
    number,
    { arrivals: number; eligible: number; activeEligible: number }
  >();
  const missing: Record<string, number> = {};
  const matches: Detail[] = [];
  let excludedInitial = 0,
    firstDay = day(now),
    lastYield = performance.now();
  for (const entry of entries) {
    // A settings query on a large library must not monopolise the collector.
    if (performance.now() - lastYield >= 6) {
      await yieldToReader();
      lastYield = performance.now();
    }
    const id = String(entry.id),
      row = editions.get(owner, id);
    if (!row) continue;
    const a = row.article;
    const saved = editions.saved(owner, a);
    const accepted = !!saved;
    if (saved && latest.has(id) && status.latest) {
      status.latest.ready++;
      if (saved.paragraphs[0].startsWith(extractPrefix))
        status.latest.extracts++;
    }
    const keepReady = !!options.continuous && latest.has(id);
    const unavailable =
      exclusion(a) ?? (row.reason === "source_limit" ? "length" : undefined);
    const excluded =
      options.continuous &&
      (unavailable === "length" || unavailable === "evidence")
        ? undefined
        : unavailable;
    const working = !!row.lease && row.due > now && row.due !== stopped;
    const inWindow =
      options.history &&
      !!pending?.get(owner, id, row.seq, now) &&
      !editions.opened(owner, id);
    const fresh = row.seq > freshAfter && Number(entry.fresh_seq) > freshAfter;
    const enrolled =
      !laptop &&
      enabled &&
      row.active &&
      (keepReady || explicit.has(id) || (options.fresh && fresh) || inWindow);
    status.total++;
    if (readableEdition(a) && a.paragraphs?.length) status.readable++;
    if (!excluded) status.eligible++;
    else status.excluded[excluded]++;
    let reason: string;
    if (accepted) {
      reason = "accepted";
      status.accepted++;
    } else {
      if (!excluded) status.eligibleMissing++;
      if (excluded) reason = excluded;
      else if (working) {
        reason = "processing";
        status.processing++;
      } else if (
        !otherRoute(row) &&
        ((row.due === stopped &&
          (!keepReady || !!failures?.get(owner, id, row.seq))) ||
          (!options.continuous && row.attempts >= attemptLimit))
      ) {
        reason =
          row.due === stopped
            ? "withheld_" + (row.reason ?? "other")
            : "retries_exhausted";
        status.failed++;
      } else if (!row.active) reason = "inactive_subscription";
      else if (laptop) reason = "laptop_on_demand";
      else if (!enabled) reason = "local_ai_off";
      else if (enrolled) {
        status.queued++;
        reason =
          options.paused && !explicit.has(id)
            ? "paused"
            : !status.remainingMs
              ? "daily_allowance"
              : row.due > now && row.due !== stopped
                ? "retry_or_sync_delay"
                : !keepReady &&
                    !explicit.has(id) &&
                    inWindow &&
                    !status.inWindow
                  ? "outside_hours"
                  : "queued";
      } else if (editions.opened(owner, id)) reason = "opened_on_demand";
      else if (otherRoute(row)) reason = "earlier_route_only";
      else if (!options.fresh && fresh) reason = "automatic_off";
      else if (entry.initial && !entry.fresh_seq && !options.history)
        reason = "initial_subscription";
      else
        reason = options.history
          ? "outside_window"
          : "before_activation_or_paused";
      missing[reason] = (missing[reason] ?? 0) + 1;
    }
    if (titles.length)
      titles.forEach((title, i) => {
        if (a.title.toLocaleLowerCase().includes(title.toLocaleLowerCase()))
          matches.push({
            match: i + 1,
            reason,
            eligible: !excluded,
            disposition: row.reason,
            attempts: row.attempts,
          });
      });
    const arrival = day(Number(entry.first_seen));
    firstDay = Math.min(firstDay, arrival);
    if (entry.initial) {
      excludedInitial++;
      continue;
    }
    const counts = daily.get(arrival) ?? {
      arrivals: 0,
      eligible: 0,
      activeEligible: 0,
    };
    counts.arrivals++;
    if (!excluded) {
      counts.eligible++;
      if (entry.active) counts.activeEligible++;
    }
    daily.set(arrival, counts);
  }
  if (measured?.estimateMs)
    status.estimatedMs = measured.estimateMs * status.queued;
  const fullDays = Math.max(0, day(now) - firstDay - 1);
  let arrivals = 0,
    eligible = 0,
    activeEligible = 0;
  for (const [stamp, counts] of daily)
    if (stamp > firstDay && stamp < day(now)) {
      arrivals += counts.arrivals;
      eligible += counts.eligible;
      activeEligible += counts.activeEligible;
    }
  const rate = (n: number) =>
    fullDays ? Number((n / fullDays).toFixed(2)) : null;
  return {
    status,
    missing,
    matches,
    measured: measured ?? null,
    arrivals: {
      firstObserved: entries.length ? date(firstDay) : null,
      through: date(day(now)),
      fullDays,
      excludedInitial,
      perDay: rate(arrivals),
      eligiblePerDay: rate(eligible),
      activeEligiblePerDay: rate(activeEligible),
      // Omitted dates within the observation period have zero arrivals.
      byDay: [...daily.entries()]
        .sort(([a], [b]) => a - b)
        .map(([stamp, row]) => ({ utc: date(stamp), ...row })),
      estimatedFreshMinutesPerDay:
        fullDays && measured?.estimateMs
          ? Number(
              (
                ((activeEligible / fullDays) * measured.estimateMs) /
                60000
              ).toFixed(2),
            )
          : null,
    },
  };
}
