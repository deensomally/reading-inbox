import type { DatabaseSync } from "node:sqlite";
import {
  displayableSummary,
  displayableInbox,
  readableEdition,
} from "../shared/edition.ts";
import type { Exclusion } from "../shared/preparation.ts";
import {
  betaEngine,
  qwenEngine,
  qwenEssenceEngine,
  qwenMailEngine,
  qwenFeedEngine,
  qwenPastedEngine,
  type StageSummary,
} from "../shared/summary.ts";
import type { ReviewEdition } from "./claim-review.ts";
import { depthEvidence } from "./depth-evidence.ts";
import { fitsEssence } from "./qwen.ts";
import { summaryCacheKey } from "./summaries.ts";
import { retainedEdition } from "./catalog.ts";

type Edition = ReviewEdition & {
  newsletterMatch?: true;
  descriptionOnly?: true;
  permissions: { copy: boolean };
  useLimits?: { copy: boolean; localAI?: boolean };
  reason?: string;
  outcome?: string;
  pagePolicy?: string;
  document?: { limitations: string[] };
};

export function permittedLocally(a: Edition) {
  return (
    readableEdition(a) &&
    a.paragraphs.length > 0 &&
    a.permissions.summarise &&
    a.permissions.copy &&
    !a.useLimits?.copy &&
    !a.useLimits?.localAI
  );
}

// A manual preview never grants rights to the original or creates passages.
export function canUsePaste(a: Edition) {
  return (
    !a.withdrawn &&
    !a.subscriberOnly &&
    !a.useLimits?.localAI &&
    !a.useLimits?.copy &&
    a.license !== "prohibited" &&
    (permittedLocally(a) ||
      (!!a.descriptionOnly &&
        a.coverage === "excerpt" &&
        !a.pagePolicy &&
        !a.permissions.display &&
        !a.permissions.retain &&
        !a.paragraphs.length))
  );
}

// A headline-only RSS entry can identify a separate, permitted newsletter.
// A withdrawal, access restriction or publisher denial must never do so.
export function canUseNewsletter(a: Edition) {
  return (
    !a.withdrawn &&
    !a.subscriberOnly &&
    a.license !== "prohibited" &&
    !a.useLimits?.localAI &&
    !a.useLimits?.copy &&
    (!a.pagePolicy ||
      a.pagePolicy ===
        "Substack permits RSS reading and prohibits automated page scraping.") &&
    a.outcome !== "access" &&
    a.outcome !== "restriction" &&
    (canUsePaste(a) ||
      (((a.coverage === "missing" &&
        a.reason === "The feed supplied no readable body.") ||
        (a.newsletterMatch &&
          a.reason === "The publisher requested no storage.")) &&
        !a.permissions.display &&
        !a.permissions.retain &&
        !a.paragraphs.length))
  );
}
export function newsletterCoverage(a: Edition) {
  return a.coverage === "missing" ? "excerpt" : a.coverage;
}

export function exclusion(
  a: Edition,
  continuous = false,
): Exclusion | undefined {
  if (a.withdrawn) return "withdrawn";
  if (!readableEdition(a) || !a.paragraphs?.length) {
    if (
      a.subscriberOnly ||
      a.outcome === "restriction" ||
      a.outcome === "access" ||
      a.pagePolicy === "prohibited" ||
      /prohibits storage|no storage|permission for retaining|cannot be transferred/i.test(
        a.reason ?? "",
      )
    )
      return "permission";
    if (
      a.outcome === "technical" ||
      /cache is full|unsupported format|format is unavailable|cannot be extracted/i.test(
        a.reason ?? "",
      )
    )
      return "technical";
    return "missing";
  }
  if (!permittedLocally(a)) return "permission";
  if (continuous) return;
  if (!fitsEssence(a)) return "length";
  if (!depthEvidence(a, "essence").admit) return "evidence";
}

// Old releases used one delivery job for several operating modes. A
// simulator result or a paid-only routing refusal says nothing about Qwen.
// Never reset a local rejection, active lease or a currently valid answer.
export function otherRoute(row: {
  reason?: string;
  preview: unknown;
  lease: unknown;
}) {
  return (
    !row.lease &&
    (row.reason === "local_only" || (!row.reason && !!row.preview))
  );
}

// Both the read-only inventory and the live window use the effective page
// edition. Avoid loading images or parsing bodies during an idle queue tick.
export class EssenceEditions {
  private readonly getRow;
  private readonly canMatch;
  private readonly cache;
  private readonly read;
  constructor(db: DatabaseSync) {
    this.canMatch = db
      .prepare("SELECT 1 FROM sqlite_schema WHERE name='newsletter_matches'")
      .get()
      ? db.prepare(
          "SELECT 1 FROM newsletter_matches WHERE article_id=? AND revision=?",
        )
      : undefined;
    this.getRow =
      db.prepare(`SELECT a.metadata,a.body,p.metadata page,p.body page_body,
        f.active,j.change_seq,j.due,j.reason,j.attempts,j.lease,j.preview
        FROM articles a JOIN feeds f ON f.id=a.feed_id
        LEFT JOIN page_editions p ON p.article_id=a.id
        LEFT JOIN essence_jobs j ON j.article_id=a.id
        WHERE f.owner=? AND a.id=?`);
    this.cache = db.prepare("SELECT result FROM ai_cache WHERE key=?");
    this.read = db
      .prepare("SELECT 1 FROM sqlite_schema WHERE name='reading_fields'")
      .get()
      ? db.prepare(`SELECT json_extract(payload,'$.opened') opened FROM reading_fields
        WHERE owner=? AND article_id=? AND field='progress'`)
      : undefined;
  }
  opened(owner: string, id: string) {
    return !!this.read?.get(owner, id)?.opened;
  }
  get(owner: string, id: string) {
    const row = this.getRow.get(owner, id);
    if (!row) return;
    const article: Edition = retainedEdition(
      JSON.parse(String(row.metadata)),
      String(row.body),
      row.page
        ? {
            metadata: String(row.page),
            body: row.page_body ? String(row.page_body) : null,
          }
        : undefined,
    );
    if (
      article.reason === "The publisher requested no storage." &&
      this.canMatch?.get(id, article.revision)
    )
      article.newsletterMatch = true;
    return {
      article,
      active: !!row.active,
      seq: Number(row.change_seq),
      due: Number(row.due),
      reason: row.reason ? String(row.reason) : undefined,
      attempts: Number(row.attempts),
      lease: row.lease,
      preview: row.preview,
    };
  }
  saved(owner: string, a: Edition) {
    if (canUseNewsletter(a)) {
      const recovered = this.cache.get(
        summaryCacheKey(owner, a.id, a.revision, a, "essence", qwenFeedEngine),
      );
      if (recovered && !a.pagePolicy) {
        const line = JSON.parse(String(recovered.result)) as StageSummary;
        if (
          line.recovered &&
          displayableInbox(line, a.revision, newsletterCoverage(a))
        )
          return line;
      }
      const row = this.cache.get(
        summaryCacheKey(owner, a.id, a.revision, a, "essence", qwenMailEngine),
      );
      if (row) {
        const s = JSON.parse(String(row.result)) as StageSummary;
        if (
          s.newsletter &&
          displayableInbox(s, a.revision, newsletterCoverage(a))
        )
          return s;
      }
    }
    if (canUsePaste(a)) {
      const key = summaryCacheKey(
        owner,
        a.id,
        a.revision,
        a,
        "essence",
        qwenPastedEngine,
      );
      const row = this.cache.get(key);
      if (row) {
        const saved = JSON.parse(String(row.result)) as StageSummary;
        if (
          saved.pasted &&
          displayableInbox(saved, a.revision, a.coverage, !!a.descriptionOnly)
        )
          return saved;
      }
    }
    if (
      a.descriptionOnly &&
      !a.withdrawn &&
      !a.subscriberOnly &&
      !a.permissions.display &&
      !a.permissions.retain &&
      !a.useLimits?.copy &&
      !a.useLimits?.localAI
    ) {
      const key = summaryCacheKey(
        owner,
        a.id,
        a.revision,
        a,
        "essence",
        qwenEssenceEngine,
      );
      const row = this.cache.get(key);
      if (!row) return;
      const saved = JSON.parse(String(row.result));
      if (displayableInbox(saved, a.revision, a.coverage, true))
        return saved as StageSummary;
      return;
    }
    if (!permittedLocally(a)) return;
    for (const engine of [qwenEssenceEngine, betaEngine, qwenEngine]) {
      const key = summaryCacheKey(
        owner,
        a.id,
        a.revision,
        a,
        "essence",
        engine,
      );
      const row = this.cache.get(key);
      if (!row) continue;
      const s: StageSummary = JSON.parse(String(row.result));
      if (
        s.engine === engine &&
        displayableSummary(
          s,
          a.revision,
          a.coverage,
          "essence",
          a.paragraphs.length,
        )
      )
        return s;
    }
  }
}
