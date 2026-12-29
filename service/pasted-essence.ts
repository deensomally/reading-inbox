import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Catalog } from "./catalog.ts";
import { EssenceEditions, canUsePaste } from "./essence-edition.ts";
import { privateUses, paywallText, storageBan } from "./private-policy.ts";
import { preferences } from "./preparation-store.ts";
import { localReading, fitsEssence } from "./qwen.ts";
import { summaryCacheKey } from "./summaries.ts";
import { FeedError } from "./types.ts";
import { qwenPastedEngine, type StageSummary } from "../shared/summary.ts";
import { displayableInbox } from "../shared/edition.ts";

type Selection = { id: string; revision: string };
const changed = () =>
  new FeedError(
    "unavailable",
    "Check the article again. Its edition, permissions or existing Essence changed.",
    409,
  );
const expired = () =>
  new FeedError(
    "expired",
    "This preview expired. Generate it again before saving.",
    409,
  );
const normal = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
export function verbatim(line: string, parts: string[], headline: string) {
  const words = normal(line),
    body = " " + normal(parts.join(" ")) + " ";
  const tokens = words.split(" ");
  return (
    !words ||
    words === normal(headline) ||
    body.includes(" " + words + " ") ||
    tokens.some(
      (_, i) =>
        i + 8 <= tokens.length &&
        body.includes(" " + tokens.slice(i, i + 8).join(" ") + " "),
    )
  );
}

// Only the local installation owner can call these routes. The existing
// /api/browser/ authentication boundary rejects browser sessions and HTTPS.
export function pasteRoutes(
  app: FastifyInstance,
  catalog: Catalog,
  owner: string,
  transport: typeof fetch | undefined,
  now: () => number = Date.now,
) {
  const db = catalog.db;
  const editions = new EssenceEditions(db);
  const hasCache = db.prepare(
    "SELECT 1 FROM ai_cache WHERE article_id=? AND revision=? AND json_extract(result,'$.depth')='essence'",
  );
  const active = db.prepare(
    "SELECT 1 FROM articles a JOIN feeds f ON f.id=a.feed_id WHERE a.id=? AND f.owner=? AND f.active=1 AND NOT EXISTS (SELECT 1 FROM reading_fields r WHERE r.owner=f.owner AND r.article_id=a.id AND r.field='archived' AND json_extract(r.payload,'$.value')=1)",
  );
  const tickets = new Map<
    string,
    {
      selection: Selection;
      seq: number;
      generation: string;
      summary: StageSummary;
      until: number;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  const shutdown = new AbortController();
  let preparing = false;
  function drop(token: string) {
    const ticket = tickets.get(token);
    if (ticket) clearTimeout(ticket.timer);
    tickets.delete(token);
  }
  app.addHook("onClose", async () => {
    shutdown.abort();
    for (const token of tickets.keys()) drop(token);
  });
  function authority(installation: string) {
    if (installation !== owner)
      throw new FeedError("forbidden", "Use the home installation.", 403);
    const p = preferences(db, owner);
    if (!p.enabled)
      throw new FeedError("disabled", "Local Qwen generation is paused.", 409);
    return p.generation;
  }
  function candidate(id: string) {
    if (!active.get(id, owner)) return;
    const row = editions.get(owner, id);
    if (
      !row ||
      row.lease ||
      row.preview ||
      !canUsePaste(row.article) ||
      hasCache.get(id, row.article.revision)
    )
      return;
    return row;
  }
  function current(s: Selection, seq?: number) {
    const row = candidate(s.id);
    if (
      !row ||
      row.article.revision !== s.revision ||
      (seq !== undefined && row.seq !== seq)
    )
      throw changed();
    return row;
  }
  const root = "/api/browser/pasted-essence";
  app.get(root + "/articles", async (req) => {
    authority(req.installation);
    const rows = db
      .prepare(
        `SELECT j.article_id id FROM essence_jobs j JOIN articles a ON a.id=j.article_id JOIN feeds f ON f.id=a.feed_id
    WHERE j.owner=? AND f.active=1 AND j.preview IS NULL AND j.lease IS NULL
    AND NOT EXISTS(SELECT 1 FROM ai_cache c WHERE c.article_id=a.id AND c.revision=a.revision AND json_extract(c.result,'$.depth')='essence')
    ORDER BY j.priority DESC,j.article_id`,
      )
      .all(owner);
    const articles = [];
    for (const entry of rows) {
      const row = candidate(String(entry.id));
      if (!row) continue;
      const a = row.article;
      const { published, received } = catalog.article(owner, a.id);
      articles.push({
        id: a.id,
        revision: a.revision,
        title: a.title,
        publication: a.publication,
        date: String(published ?? received).slice(0, 10),
      });
    }
    return { articles };
  });
  const fields = {
    id: { type: "string", minLength: 1, maxLength: 80 },
    revision: { type: "string", pattern: "^[a-f0-9]{64}$" },
  };
  app.post<{ Body: Selection & { text: string } }>(
    root + "/preview",
    {
      bodyLimit: 65000,
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["id", "revision", "text"],
          properties: {
            ...fields,
            text: { type: "string", minLength: 1, maxLength: 30000 },
          },
        },
      },
    },
    async (req, reply) => {
      const generation = authority(req.installation);
      const { id, revision, text } = req.body;
      const selection = { id, revision };
      const { seq, article } = current(selection);
      if (preparing || tickets.size >= 6)
        throw new FeedError(
          "busy",
          "Finish the open previews or wait a few minutes.",
          409,
        );
      const parts = text
        .split(/\r\n?|\n/)
        .map((t) => t.trim())
        .filter(Boolean);
      if (
        !parts.length ||
        !/\p{L}/u.test(text.replace(/https?:\/\/\S+/gi, "")) ||
        normal(text) === normal(article.title)
      )
        throw new FeedError(
          "input",
          "Paste substantive source text, beyond the headline or a link.",
        );
      if (parts.length > 240 || Buffer.byteLength(text) > 30000)
        throw new FeedError(
          "length",
          "Choose a shorter passage. Nothing was cut off.",
        );
      const limits = privateUses(true, null, "", text);
      if (
        !limits.summarise ||
        !limits.copy ||
        storageBan.test(text) ||
        paywallText.test(text)
      )
        throw new FeedError(
          "rights",
          "There is an access or reuse notice in this text. No summary was made.",
        );
      // Deliberately provide no metadata as additional evidence.
      const input = {
        id,
        revision,
        title: "",
        publication: "",
        author: null,
        coverage: "excerpt" as const,
        paragraphs: parts,
        permissions: {
          ...limits,
          retain: false,
          externalAI: false,
          externalReviewable: false,
        },
      };
      if (!fitsEssence(input))
        throw new FeedError(
          "length",
          "Choose a shorter passage. Nothing was cut off.",
        );
      const cancellation = new AbortController();
      const disconnect = () => {
        if (!reply.raw.writableEnded) cancellation.abort();
      };
      reply.raw.once("close", disconnect);
      const signal = AbortSignal.any([
        shutdown.signal,
        cancellation.signal,
        AbortSignal.timeout(140000),
      ]);
      const guard = () => {
        signal.throwIfAborted();
        if (generation !== authority(req.installation)) throw changed();
        current(selection, seq);
      };
      preparing = true;
      try {
        const draft = await localReading(input, "essence", {
          transport,
          signal,
          guard,
        });
        guard();
        const ids = [...new Set(draft.evidence.flat())].sort((a, b) => a - b);
        const summary: StageSummary = {
          engine: qwenPastedEngine,
          depth: "essence",
          revision,
          coverage: article.coverage as StageSummary["coverage"],
          paragraphs: draft.paragraphs,
          evidence: [],
          pasted: true,
        };
        if (
          draft.advisory ||
          !ids.length ||
          ids.some((i) => !Number.isInteger(i) || i < 1 || i > parts.length) ||
          !displayableInbox(
            summary,
            revision,
            article.coverage,
            !!article.descriptionOnly,
          ) ||
          verbatim(summary.paragraphs[0], parts, article.title)
        )
          throw new FeedError(
            "withheld",
            "Choose a more substantial passage. This preview could not be saved safely.",
          );
        const token = randomUUID();
        const ttl = 10 * 60 * 1000;
        // Only a checked paraphrase and the exact article identity survive this request.
        const timer = setTimeout(() => drop(token), ttl);
        timer.unref();
        tickets.set(token, {
          selection,
          seq,
          generation,
          summary,
          until: now() + ttl,
          timer,
        });
        return { token, lines: summary.paragraphs, passages: ids };
      } finally {
        preparing = false;
        reply.raw.off("close", disconnect);
      }
    },
  );
  app.post<{ Body: Selection & { token: string } }>(
    root + "/save",
    {
      bodyLimit: 512,
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["id", "revision", "token"],
          properties: {
            ...fields,
            token: { type: "string", maxLength: 40, minLength: 36 },
          },
        },
      },
    },
    async (req) => {
      const { token, id, revision } = req.body;
      const ticket = tickets.get(token);
      if (
        !ticket ||
        ticket.selection.id !== id ||
        ticket.selection.revision !== revision ||
        ticket.until <= now() ||
        ticket.generation !== authority(req.installation)
      )
        throw expired();
      return catalog.transaction(() => {
        const { article } = current(ticket.selection, ticket.seq);
        const result = JSON.stringify(ticket.summary);
        const key = summaryCacheKey(
          owner,
          id,
          revision,
          article,
          "essence",
          qwenPastedEngine,
        );
        db.prepare(
          "INSERT INTO ai_cache (key,article_id,revision,result) VALUES(?,?,?,?)",
        ).run(key, id, revision, result);
        const updated = db
          .prepare(
            "UPDATE essence_jobs SET preview=?,reason=NULL,due=0 WHERE owner=? AND article_id=? AND change_seq=? AND lease IS NULL AND preview IS NULL",
          )
          .run(result, owner, id, ticket.seq);
        if (
          updated.changes !== 1 ||
          editions.saved(owner, article)?.engine !== qwenPastedEngine
        )
          throw changed();
        drop(token);
        return { saved: true };
      });
    },
  );
}
