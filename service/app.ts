import { removePublication } from "./removal.ts";
import { randomUUID } from "node:crypto";
import { pasteRoutes } from "./pasted-essence.ts";
import { essenceIndex } from "./essence-index.ts";
import { preparationRoutes } from "./preparation-api.ts";
import { PrivateBeta, type BetaOptions } from "./private-beta.ts";
import { EssenceQueue } from "./essence-queue.ts";
import { Summaries, type AIOptions } from "./summaries.ts";
import { LocalQwen } from "./local-qwen.ts";
import { qwenEngine, summaryDepths, type Depth } from "../shared/summary.ts";
import { previewOpml, validateOutline, exportOpml } from "./opml.ts";
import { opmlByteLimit, type Outline } from "../shared/opml.ts";
import Fastify from "fastify";
import { Catalog } from "./catalog.ts";
import { Poller, type PollOptions } from "./poller.ts";
import { FeedError } from "./types.ts";
import { readerOrigin, type Tailnet } from "./tailnet.ts";
import { ReadingSync, readingSchema } from "./reading-sync.ts";
import type { ReadingBatch } from "../shared/reading-sync.ts";
import { Replica } from "./replica.ts";
import { installation, type Config } from "./replica-log.ts";
import { maxBytes, type Send, type Wire } from "./replica-link.ts";
import { BrowserAccess } from "./browser-access.ts";

declare module "fastify" {
  interface FastifyRequest {
    installation: string;
    readerOrigin: string;
  }
}

const paging = {
  type: "object",
  additionalProperties: false,
  properties: {
    limit: { type: "integer", minimum: 1, maximum: 100, default: 50 },
    cursor: { type: "string", minLength: 1, maxLength: 1200 },
    bodies: { type: "boolean", default: false },
  },
};
type PageQuery = { limit: number; cursor?: string; bodies: boolean };
type Id = { id: string };
import {
  DescriptionInbox,
  type DescriptionScope,
} from "./description-inbox.ts";
import { grantStore } from "./gmail-grant.ts";
import { PublisherRecovery } from "./publisher-recovery.ts";
import { SubstackDiscovery } from "./substack.ts";
import { GmailWorker } from "./gmail-worker.ts";
export function feedApp(
  catalog: Catalog,
  options: PollOptions & {
    readerPort?: number;
    gmailDirectory?: string;
    descriptionRequest?: DescriptionScope;
    tailnet?: Tailnet;
    hybrid?: Config;
    peerTransport?: Send;
    ai?: AIOptions;
    passagesOnly?: boolean;
    privateBeta?: BetaOptions;
    localQwen?: { transport?: typeof fetch };
  } = {},
) {
  if (options.tailnet && !options.localQwen)
    throw Error("Private access requires local Qwen mode.");
  const saved = installation(catalog);
  const hybrid = options.hybrid;
  if (saved?.role === "laptop" && hybrid?.role !== "laptop")
    throw Error(
      "Start the laptop with the original hybrid settings to keep its scheduler off.",
    );
  if ((saved || hybrid) && !options.localQwen)
    throw Error("Hybrid libraries allow local Qwen only.");
  if (
    hybrid &&
    (hybrid.role === "home"
      ? options.tailnet?.host !== hybrid.host
      : !!options.tailnet)
  )
    throw Error("Only home may serve the private HTTPS address.");
  const app = Fastify({
    logger: false,
    bodyLimit: 8192,
    requestTimeout: 45000,
    trustProxy: false,
    ajv: { customOptions: { removeAdditional: false } },
  });
  catalog.applyPublisherTerms(options.terms ?? new Map());
  const descriptions =
    hybrid?.role === "home" && options.localQwen && options.descriptionRequest
      ? new DescriptionInbox(catalog, hybrid.owner, options.descriptionRequest)
      : undefined;
  const poller = new Poller(catalog, { ...options, descriptions });
  if (
    options.localQwen &&
    (options.ai || options.privateBeta || options.passagesOnly)
  )
    throw Error("Select one reading mode.");
  const summaries = options.localQwen
    ? new LocalQwen(catalog, options.localQwen.transport, descriptions)
    : options.privateBeta && !options.passagesOnly
      ? new PrivateBeta(catalog, { now: options.now, ...options.privateBeta })
      : new Summaries(catalog, { now: options.now, ...options.ai });
  const essences = options.passagesOnly
    ? undefined
    : new EssenceQueue(catalog, summaries, options.now);
  const replica =
    hybrid && summaries instanceof LocalQwen
      ? new Replica(
          catalog,
          hybrid,
          summaries,
          poller,
          options.peerTransport,
          options.terms,
          options.now,
        )
      : undefined;
  const store =
    hybrid?.role === "home" && options.gmailDirectory
      ? grantStore(options.gmailDirectory, installation(catalog)!.id)
      : undefined;
  const newsletters =
    hybrid?.role === "home" && summaries instanceof LocalQwen
      ? new GmailWorker(
          catalog,
          hybrid.owner,
          summaries,
          store,
          fetch,
          new PublisherRecovery(catalog, hybrid.owner, poller, options.now),
        )
      : undefined;
  const substack =
    store && hybrid?.role === "home" && newsletters
      ? new SubstackDiscovery(store, poller, hybrid.owner)
      : undefined;
  app.addHook("onListen", async () => {
    substack?.start();
    newsletters?.start();
    if (!replica?.laptop) essences?.start();
    replica?.start();
  });
  function requireSummaries() {
    if (options.passagesOnly)
      throw new FeedError(
        "passages_only",
        "This reader uses publisher passages and Original.",
        409,
      );
  }
  const access = new BrowserAccess(catalog, options.now);
  const readerPort =
    options.readerPort ?? Number(process.env.READING_BOX_READER_PORT ?? 4173);
  app.decorateRequest("installation", "");
  app.decorateRequest("readerOrigin", "");
  app.addHook("onRequest", async (req, reply) => {
    reply
      .header("Cache-Control", "no-store")
      .header("X-Content-Type-Options", "nosniff")
      .header(
        "Content-Security-Policy",
        "default-src 'none'; frame-ancestors 'none'",
      );
    const origin = readerOrigin(req.headers, options.tailnet);
    if (
      !origin ||
      (req.headers.origin !== undefined && req.headers.origin !== origin) ||
      req.headers["sec-fetch-site"] === "cross-site"
    )
      throw new FeedError(
        "forbidden",
        "Use the configured same-origin reader.",
        403,
      );
    const route = req.routeOptions.url;
    req.readerOrigin = origin;
    const remote = origin.startsWith("https://");
    if (route === "/api/peer") {
      if (
        !remote ||
        req.headers.origin ||
        req.headers["sec-fetch-site"] ||
        req.headers.authorization
      )
        throw new FeedError("forbidden", "Use the paired installation.", 403);
      return;
    }
    const handshake =
      route === "/api/browser/pair" ||
      route === "/api/browser/challenge" ||
      route === "/api/browser/login";
    const session = req.headers.authorization?.match(
      /^Session ([\w-]{43})$/,
    )?.[1];
    if (handshake || session) {
      if (
        (!remote && new URL(origin).port !== String(readerPort)) ||
        req.headers["x-reading-box-client"] !== "1" ||
        (req.headers["sec-fetch-site"] &&
          req.headers["sec-fetch-site"] !== "same-origin") ||
        (req.method !== "GET" && req.headers.origin !== origin)
      )
        throw new FeedError(
          "forbidden",
          "Open the reader at its configured address.",
          403,
        );
      if (handshake) {
        access.rateLimit();
        return;
      }
    }
    const admin = route?.startsWith("/api/browser/");
    const token = req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1] ?? "";
    const installation =
      session && !admin
        ? access.owner(session, origin)
        : !remote &&
            !session &&
            !req.headers.origin &&
            !req.headers["sec-fetch-site"]
          ? catalog.authenticate(token)
          : null;
    if (!installation)
      throw new FeedError(
        "unauthorized",
        "A local installation credential is required.",
        401,
      );
    req.installation = installation;
  });
  if (
    hybrid?.role === "home" &&
    options.localQwen &&
    summaries instanceof LocalQwen &&
    essences?.preparation
  )
    pasteRoutes(
      app,
      catalog,
      hybrid.owner,
      options.localQwen.transport,
      options.now,
    );
  if (essences?.preparation)
    preparationRoutes(app, catalog, essences.preparation, replica, options.now);
  if (replica) {
    if (!replica.laptop)
      app.post<{ Body: Wire }>(
        "/api/peer",
        { bodyLimit: maxBytes },
        async (req) => {
          if (req.body.action !== "exchange") access.rateLimit();
          return replica.serve(req.body);
        },
      );
    app.post<{ Body: { action: string; code?: string } }>(
      "/api/browser/hybrid",
      async (req) => {
        if (req.installation !== replica.owner)
          throw new FeedError("forbidden", "Use the configured profile.", 403);
        switch (req.body.action) {
          case "offer":
            return replica.link.offer();
          case "revoke":
            replica.link.revoke();
            break;
          case "join":
            await replica.link.join(req.body.code ?? "");
            void replica.sync();
            break;
          case "rescan":
            replica.rescan();
            void replica.sync();
            break;
          case "sync":
            void replica.sync();
            break;
          case "status":
            break;
          default:
            throw new FeedError("unsupported", "Unknown service command.");
        }
        return replica.status();
      },
    );
    app.post("/api/sync", async (req) => {
      if (req.installation !== replica.owner)
        throw new FeedError("forbidden", "Use the configured profile.", 403);
      await replica.sync();
      return replica.status();
    });
  }
  const fields = (names: string[]) => ({
    schema: {
      body: {
        type: "object",
        additionalProperties: false,
        required: names,
        properties: Object.fromEntries(
          names.map((k) => [
            k,
            { type: "string", minLength: 1, maxLength: 256 },
          ]),
        ),
      },
    },
  });
  app.post("/api/browser/codes", async (req) => access.code(req.installation));
  app.post("/api/browser/laptop-code", async (req) => {
    if (!options.tailnet)
      throw new FeedError(
        "disabled",
        "Start the private reader on your home PC first.",
        409,
      );
    return access.code(req.installation, "https://" + options.tailnet.host);
  });
  app.get("/api/browser/devices", async (req) =>
    access.devices(req.installation),
  );
  app.delete<{ Params: Id }>("/api/browser/devices/:id", async (req, reply) => {
    access.revoke(req.installation, req.params.id);
    return reply.code(204).send();
  });
  app.delete("/api/browser/devices", async (req, reply) => {
    access.revoke(req.installation);
    return reply.code(204).send();
  });
  app.post<{ Body: { code: string; spki: string } }>(
    "/api/browser/pair",
    fields(["code", "spki"]),
    async (req) => access.pair(req.body.code, req.body.spki, req.readerOrigin),
  );
  app.post<{ Body: { deviceId: string } }>(
    "/api/browser/challenge",
    fields(["deviceId"]),
    async (req) => access.challenge(req.body.deviceId, req.readerOrigin),
  );
  app.post<{ Body: { deviceId: string; nonce: string; signature: string } }>(
    "/api/browser/login",
    fields(["deviceId", "nonce", "signature"]),
    async (req) =>
      access.login(
        req.body.deviceId,
        req.body.nonce,
        req.body.signature,
        req.readerOrigin,
      ),
  );
  app.setErrorHandler((err, _, res) => {
    if (err instanceof FeedError) {
      if (err.retryAt)
        res.header("Retry-After", new Date(err.retryAt).toUTCString());
      return res
        .code(err.status)
        .send({ error: err.code, message: err.message });
    }
    const status =
      err && typeof err === "object" && "statusCode" in err
        ? Number(err.statusCode)
        : 500;
    return res.code(status >= 400 && status < 500 ? status : 500).send(
      status >= 400 && status < 500
        ? {
            error: "invalid_request",
            message: "Check the request parameters and JSON body.",
          }
        : {
            error: "service_error",
            message: "The feed service could not complete the request.",
          },
    );
  });
  app.post<{ Body: { xml: string } }>(
    "/api/opml/preview",
    {
      bodyLimit: 6 * opmlByteLimit + 128,
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["xml"],
          properties: { xml: { type: "string", maxLength: opmlByteLimit } },
        },
      },
    },
    async (req) => ({
      rows: previewOpml(catalog, req.installation, req.body.xml),
    }),
  );
  const outlineOptions = {
    bodyLimit: 128 * 1024,
    schema: {
      body: {
        type: "object",
        additionalProperties: false,
        required: ["xmlUrl", "title", "folders"],
        properties: {
          xmlUrl: { type: "string", minLength: 1, maxLength: 4096 },
          htmlUrl: { type: "string", minLength: 1, maxLength: 4096 },
          title: { type: "string", maxLength: 512 },
          folders: {
            type: "array",
            maxItems: 16,
            items: { type: "string", minLength: 1, maxLength: 512 },
          },
        },
      },
    },
  };
  app.post<{ Body: Outline }>("/api/opml/check", outlineOptions, async (req) =>
    poller.inspectOutline(req.installation, validateOutline(req.body)),
  );
  app.post<{ Body: Outline }>(
    "/api/opml/import",
    outlineOptions,
    async (req) => {
      const entry = validateOutline(req.body);
      return poller.subscribe(req.installation, entry.xmlUrl, entry);
    },
  );
  app.get("/api/opml/export", async (req) => ({
    xml: exportOpml(catalog, req.installation),
  }));
  app.get("/api/ai", async (req) => {
    const settings = summaries.settings(req.installation);
    return options.passagesOnly ? { ...settings, enabled: false } : settings;
  });
  app.post<{ Body: { enabled: boolean; capCents: number; approval?: string } }>(
    "/api/ai",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["enabled", "capCents"],
          properties: {
            enabled: { type: "boolean" },
            approval: { type: "string", maxLength: 64 },
            capCents: { type: "integer", minimum: 0, maximum: 1000000 },
          },
        },
      },
    },
    async (req) => {
      requireSummaries();
      if (req.body.approval === qwenEngine && !(summaries instanceof LocalQwen))
        throw new FeedError(
          "settings_changed",
          "The service mode changed. Reopen summary settings.",
          409,
        );
      return summaries.configure(
        req.installation,
        req.body.enabled,
        req.body.capCents,
        req.body.approval,
      );
    },
  );
  // The optional Essence-only filter must work beyond the currently visible
  // rows. Page through cache IDs only, then use the same edition checks as the
  // ordinary inbox. Never use this route to request new work.
  // Order snapshots at the authority, before the transport can delay them.
  // A boot nonce separates restarts (including a restored older database).
  // A header keeps the snapshot out of portable readings and replica data.
  const boot = randomUUID();
  let snapshot = 0;
  const order = () => boot + "/" + ++snapshot;
  // Two booleans with independent clocks. Available to every authenticated
  // browser, including standalone installations without article-state sync.
  app.post("/api/reading-depths", { bodyLimit: 512 }, async (req) => {
    const before = catalog.depths.read(req.installation);
    const choices = catalog.depths.exchange(req.installation, req.body);
    if (
      replica?.laptop &&
      req.installation === replica.owner &&
      JSON.stringify(before) !== JSON.stringify(choices)
    )
      void replica.sync();
    return choices;
  });
  let index: ReturnType<typeof essenceIndex> | undefined;
  app.get<{ Querystring: { after?: string; since?: string } }>(
    "/api/essence-index",
    {
      schema: {
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            after: { type: "string", maxLength: 80 },
            since: { type: "string", maxLength: 96 },
          },
        },
      },
    },
    async (req, reply) => {
      reply.header("x-reading-box-snapshot", order());
      index ??= essenceIndex(catalog.db);
      const { ids, after, cursor } = index(
        req.installation,
        req.query.after,
        req.query.since,
      );
      return {
        items: essences?.previews(req.installation, ids) ?? [],
        after,
        // Other modes can publish legacy previews separately from ai_cache.
        ...(essences?.preparation && { cursor }),
      };
    },
  );
  app.post<{ Body: { ids: string[] } }>(
    "/api/inbox-essences",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["ids"],
          properties: {
            ids: {
              type: "array",
              maxItems: 64,
              items: { type: "string", maxLength: 80 },
            },
          },
        },
      },
    },
    async (req, reply) => {
      reply.header("x-reading-box-snapshot", order());
      return essences?.previews(req.installation, req.body.ids) ?? [];
    },
  );
  app.post<{
    Params: Id;
    Body: {
      revision: string;
      depth: Depth;
      cachedOnly?: boolean;
      moreDetail?: boolean;
      depthClock?: number;
    };
  }>(
    "/api/articles/:id/summary",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["revision", "depth"],
          properties: {
            revision: { type: "string", pattern: "^[a-f0-9]{64}$" },
            depth: { enum: summaryDepths },
            cachedOnly: { type: "boolean" },
            moreDetail: { type: "boolean" },
            depthClock: { type: "integer", minimum: 0, maximum: 1_000_000_000 },
          },
        },
      },
    },
    async (req, reply) => {
      requireSummaries();
      const { cachedOnly, moreDetail, revision, depth } = req.body;
      catalog.depths.check(req.installation, depth, req.body.depthClock);
      if (cachedOnly && summaries instanceof Summaries)
        throw new FeedError(
          "cache_miss",
          "Cached personal beta summaries require the personal beta service.",
          409,
        );
      try {
        return await summaries.request(
          req.installation,
          req.params.id,
          revision,
          depth,
          false,
          cachedOnly ? "cached" : moreDetail ? "detail" : undefined,
        );
      } finally {
        // A delayed rejection may otherwise evict a later confirmed reading.
        reply.header("x-reading-box-snapshot", order());
      }
    },
  );
  app.get("/api/recovery", async (req) =>
    catalog.recoveryStatus(req.installation),
  );
  app.post<{ Body: { saved: string[]; start?: boolean } }>(
    "/api/recovery",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["saved"],
          properties: {
            start: { type: "boolean" },
            saved: {
              type: "array",
              maxItems: 150,
              items: { type: "string", format: "uuid" },
            },
          },
        },
      },
    },
    async (req) =>
      catalog.requestRecovery(req.installation, req.body.saved, req.body.start),
  );
  if (options.tailnet || replica) {
    const readings = new ReadingSync(catalog);
    app.post<{ Body: ReadingBatch }>(
      "/api/reading",
      { bodyLimit: 65536, schema: { body: readingSchema } },
      async (req) => readings.exchange(req.installation, req.body),
    );
  }
  app.get("/api/subscriptions", async (req) => ({
    items: catalog.subscriptions(req.installation),
    personalBeta: summaries instanceof PrivateBeta,
    ...((options.tailnet || replica) && { readingSync: true }),
    ...(replica &&
      replica.owner === req.installation && { hybrid: replica.status() }),
    ...(summaries instanceof LocalQwen && { localQwen: true }),
  }));
  app.post<{ Body: { url: string } }>(
    "/api/subscriptions",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["url"],
          properties: {
            url: { type: "string", minLength: 1, maxLength: 4096 },
          },
        },
      },
    },
    async (req) => poller.subscribe(req.installation, req.body.url),
  );
  app.post<{ Params: Id; Body: { operation: string; archive: boolean } }>(
    "/api/subscriptions/:id/remove",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["operation", "archive"],
          properties: {
            operation: { type: "string", format: "uuid" },
            archive: { type: "boolean" },
          },
        },
      },
    },
    async (req) =>
      removePublication(
        catalog,
        req.installation,
        req.params.id,
        req.body,
        !!(options.tailnet || replica),
      ),
  );
  app.delete<{ Params: Id }>("/api/subscriptions/:id", async (req, reply) => {
    catalog.unsubscribe(req.installation, req.params.id);
    return reply.code(204).send();
  });
  app.post<{ Params: Id }>("/api/subscriptions/:id/refresh", async (req) =>
    replica?.laptop && replica.owner === req.installation
      ? replica.refresh(req.params.id)
      : poller.refresh(req.installation, req.params.id),
  );
  app.get<{ Querystring: PageQuery }>(
    "/api/articles",
    { schema: { querystring: paging } },
    async (req) => {
      const page = catalog.articles(
        req.installation,
        req.query.limit,
        req.query.cursor,
      );
      if (req.query.bodies)
        page.items = page.items.map((a) =>
          catalog.article(req.installation, a.id),
        );
      return page;
    },
  );
  app.post<{ Params: Id }>("/api/articles/:id/original", async (req) => {
    const issue = await poller.original(req.installation, req.params.id);
    return {
      revision: catalog.article(req.installation, req.params.id).revision,
      issue,
    };
  });
  app.get<{ Params: Id }>("/api/articles/:id", async (req) =>
    catalog.article(req.installation, req.params.id),
  );
  app.get<{ Querystring: PageQuery }>(
    "/api/changes",
    { schema: { querystring: paging } },
    async (req) => {
      const page = catalog.changes(
        req.installation,
        req.query.limit,
        req.query.cursor,
      );
      if (req.query.bodies)
        for (const item of page.items)
          item.article = catalog.article(req.installation, item.article.id);
      return page;
    },
  );
  app.addHook("preClose", async () => {
    await substack?.stop();
    await newsletters?.stop();
    await replica?.stop();
    await essences?.stop();
  });
  app.addHook("onClose", async () => {
    await poller.stop();
    descriptions?.clear();
    catalog.close();
  });
  return { app, poller, replica };
}
