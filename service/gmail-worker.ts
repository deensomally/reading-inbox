import type { PublisherRecovery } from "./publisher-recovery.ts";
import type { Catalog } from "./catalog.ts";
import type { LocalQwen } from "./local-qwen.ts";
import {
  canUseNewsletter,
  EssenceEditions,
  newsletterCoverage,
} from "./essence-edition.ts";
import { summaryCacheKey } from "./summaries.ts";
import { digest, FeedError } from "./types.ts";
import { displayableInbox } from "../shared/edition.ts";
import {
  qwenFeedEngine,
  qwenMailEngine,
  type StageSummary,
} from "../shared/summary.ts";
import { continuousEssence } from "./qwen.ts";
import { depthEvidence } from "./depth-evidence.ts";
import { latestInbox, plan, stopped } from "./preparation-store.ts";
import { exchange, gmail, MissingLabel, Reconnect } from "./gmail-api.ts";
import type { grantStore } from "./gmail-grant.ts";
import { matchNewsletter, newsletter, type Target } from "./newsletter.ts";
import { verbatim } from "./pasted-essence.ts";
import { installation } from "./replica-log.ts";

type Store = Pick<
  NonNullable<ReturnType<typeof grantStore>>,
  "current" | "load"
>;
type Delivery = NonNullable<ReturnType<typeof newsletter>>;
const stale = () =>
  new FeedError("changed", "The selected edition or permission changed.");

// Reuse the latest-100 definition, including archive and subscription checks.
// A feed must have exhausted its normal attempt first. Do not take its lease.
export class GmailWorker {
  private readonly catalog: Catalog;
  private readonly owner: string;
  private readonly ai: LocalQwen;
  private readonly store?: Store;
  private readonly recovery?: PublisherRecovery;
  private readonly transport: typeof fetch;
  private readonly shutdown = new AbortController();
  private timer?: ReturnType<typeof setTimeout>;
  private active?: Promise<void>;
  private readonly skipped = new Map<string, string>();
  private warning = "";
  constructor(
    catalog: Catalog,
    owner: string,
    ai: LocalQwen,
    store: Store | undefined,
    transport = fetch,
    recovery?: PublisherRecovery,
  ) {
    this.catalog = catalog;
    this.owner = owner;
    this.ai = ai;
    this.store = store;
    this.recovery = recovery;
    this.transport = transport;
  }

  private generation() {
    const { owner, catalog } = this,
      config = installation(catalog);
    if (
      config?.role !== "home" ||
      config.owner !== owner ||
      this.shutdown.signal.aborted
    )
      return;
    const p = plan(catalog.db, owner);
    if (p.enabled && p.options.continuous && !p.options.paused)
      return p.generation;
  }
  private candidates(): Target[] {
    const {
      owner,
      catalog: { db },
    } = this;
    const eligible = db
      .prepare(
        `WITH latest AS (${latestInbox(db)})
      SELECT j.article_id id,j.change_seq seq,j.priority date,json_extract(a.metadata,'$.url') url
      FROM latest i JOIN essence_jobs j ON i.article_id=j.article_id
      JOIN articles a ON a.id=j.article_id JOIN feeds f ON f.id=a.feed_id
      JOIN continuous_failures x ON x.article_id=j.article_id AND x.change_seq=j.change_seq
      WHERE j.due=? AND f.active=1 AND f.paused=0 AND j.lease IS NULL AND j.preview IS NULL
      AND NOT EXISTS(SELECT 1 FROM ai_cache c WHERE c.article_id=j.article_id AND c.revision=coalesce(
        (SELECT json_extract(metadata,'$.revision') FROM page_editions WHERE article_id=a.id),a.revision)
        AND json_extract(c.result,'$.depth')='essence')
      ORDER BY j.priority DESC,j.article_id`,
      )
      .all(owner, stopped);
    const editions = new EssenceEditions(db);
    return eligible.flatMap((r) => {
      const a = editions.get(owner, String(r.id))?.article;
      if (!a || !r.url || !canUseNewsletter(a)) return [];
      return [
        {
          id: a.id,
          seq: Number(r.seq),
          date: Number(r.date),
          title: a.title,
          revision: a.revision,
          publication: a.publication,
          url: String(r.url),
        },
      ];
    });
  }

  private async prepare(
    { target: t, paragraphs }: Delivery,
    valid: () => boolean,
    selected: () => Promise<boolean>,
    kind?: StageSummary["recovered"],
  ) {
    const engine = kind ? qwenFeedEngine : qwenMailEngine;
    const { catalog, owner } = this,
      db = catalog.db;
    const editions = new EssenceEditions(db);
    return this.ai.newsletter(
      owner,
      this.shutdown.signal,
      async (signal, transport) => {
        const guard = () => {
          signal.throwIfAborted();
          if (
            !valid() ||
            !this.candidates().some(
              (x) =>
                x.id === t.id && t.revision === x.revision && t.seq === x.seq,
            )
          )
            throw stale();
        };
        guard();
        const input = {
          id: t.id,
          revision: t.revision,
          coverage: "excerpt" as const,
          paragraphs,
          ...(kind === "description" ? { descriptionOnly: true as const } : {}),
          title: "",
          publication: "",
          author: null,
          permissions: {
            display: false,
            retain: false,
            externalAI: false,
            externalReviewable: false,
            summarise: true,
            copy: false,
            export: false,
          },
        };
        const draft = await continuousEssence(
          input,
          { transport, signal, guard, correct: true },
          depthEvidence(input, "essence"),
        );
        guard();
        const line = draft.paragraphs[0] ?? "";
        if (
          /https?:\/\/|www\.|@/i.test(line) ||
          verbatim(line, paragraphs, t.title)
        )
          throw new FeedError("invalid_summary", "Unusable newsletter result.");
        if (!(await selected())) throw stale();
        return catalog.transaction(() => {
          guard();
          const article = editions.get(owner, t.id)!.article;
          const summary: StageSummary = {
            ...draft,
            engine,
            ...(kind ? { recovered: kind } : { newsletter: true as const }),
            coverage: newsletterCoverage(article),
            depth: "essence",
            revision: t.revision,
            evidence: [],
          };
          if (!displayableInbox(summary, t.revision, summary.coverage))
            throw new FeedError(
              "invalid_summary",
              "Unusable newsletter result.",
            );
          const key = summaryCacheKey(
            owner,
            t.id,
            t.revision,
            article,
            "essence",
            engine,
          );
          const value = JSON.stringify(summary);
          db.prepare("INSERT INTO ai_cache VALUES(?,?,?,?)").run(
            key,
            t.id,
            t.revision,
            value,
          );
          const updated = db
            .prepare(
              "UPDATE essence_jobs SET preview=?,reason=NULL,due=0 WHERE owner=? AND article_id=? AND change_seq=? AND lease IS NULL AND preview IS NULL",
            )
            .run(value, owner, t.id, t.seq);
          if (
            updated.changes !== 1 ||
            editions.saved(owner, article)?.engine !== engine
          )
            throw stale();
          return summary;
        });
      },
    );
  }
  async scan() {
    const generation = this.generation(),
      signal = this.shutdown.signal;
    if (!generation || !this.ai.availableForBackground) return;
    const active = () => this.generation() === generation;
    let targets = this.candidates();
    if (!targets.length) return;
    if (this.recovery) {
      const found = await this.recovery.next(targets, active);
      if (!active()) return;
      if (found) {
        try {
          await this.prepare(found, active, async () => active(), found.kind);
          return;
        } catch (error) {
          if (
            !(error instanceof FeedError) ||
            ![
              "invalid_summary",
              "unsupported_claim",
              "source_limit",
              "invalid_review",
            ].includes(error.code)
          )
            throw error;
        }
      }
      const recovery = this.recovery;
      targets = this.candidates().filter((t) => recovery.mailReady(t));
    }
    const store = this.store;
    const key = store?.current();
    if (!store || !key || !targets.length || !this.ai.availableForBackground)
      return;
    const valid = () =>
      this.generation() === generation && store.current() === key;
    const signature = digest(JSON.stringify(targets.map((t) => t.seq)));
    const grant = await store.load();
    if (!valid()) return;
    const token = await exchange(
      grant,
      { refresh_token: grant.refresh_token },
      signal,
      this.transport,
    );
    if (!valid()) return;
    const list = await gmail(
      token.access_token,
      signal,
      this.transport,
    ).selected(grant.label);
    const recent = new Set(list.map((m) => digest(key + m.id)));
    for (const id of this.skipped.keys())
      if (!recent.has(id)) this.skipped.delete(id);
    let checks = 0;
    for (const message of list) {
      if (!valid() || !this.ai.availableForBackground || checks >= 20) break;
      const id = digest(key + message.id);
      if (this.skipped.get(id) === signature) continue;
      checks++;
      const msg = await message.newsletter(
        (m) => valid() && !!matchNewsletter(m, targets),
      );
      let delivery: Delivery | undefined;
      try {
        if (msg) delivery = newsletter(msg, targets);
      } catch {
        // Malformed MIME or HTML must not block the next newsletter.
      }
      if (delivery) {
        try {
          await this.prepare(delivery, valid, message.stillSelected);
          return;
        } catch (error) {
          if (
            !(error instanceof FeedError) ||
            ![
              "invalid_summary",
              "unsupported_claim",
              "source_limit",
              "invalid_review",
            ].includes(error.code)
          )
            throw error;
        }
      }
      this.skipped.set(id, signature);
    }
  }
  start() {
    const tick = () => {
      this.active = this.scan()
        .then(() => {
          this.warning = "";
        })
        .catch((e: unknown) => {
          const warning =
            e instanceof MissingLabel
              ? "Check the Reading Box label."
              : e instanceof Reconnect
                ? "Reconnect the Google account on this PC."
                : "Check the connection and local Qwen.";
          if (warning !== this.warning)
            console.warn("Newsletter check deferred. " + warning);
          this.warning = warning;
        })
        .finally(() => {
          if (!this.shutdown.signal.aborted)
            this.timer = setTimeout(tick, 120000);
        });
    };
    this.timer = setTimeout(tick, 15000);
  }
  async stop() {
    this.shutdown.abort();
    clearTimeout(this.timer);
    await this.active;
    this.recovery?.clear();
  }
}
