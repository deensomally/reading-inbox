import type { BetaOptions } from "../../service/private-beta.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:net";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { preview, type InlineConfig } from "vite";
import { privateReader, type Tailnet } from "../../service/tailnet.ts";
import { Catalog, INTERVAL } from "../../service/catalog.ts";
import { feedApp } from "../../service/app.ts";
import { readProofs } from "../../service/config.ts";
import { publisher, fixture, rss, item, example } from "../feeds/publisher.ts";
import { addNotebook, riverProof } from "../originals/source.ts";
import { debianReview } from "../../shared/reviewed-article.ts";
import { feedProxyPath } from "../../shared/reader-launch.ts";

// Chrome on the emulator keeps one profile across these disposable libraries.
// A released TCP port can still have a paired IndexedDB and an active worker.
// Hold each collision open until the OS gives this reader a fresh origin.
const readerPorts = new Set<number>();
async function isolatedReader(options: InlineConfig) {
  const collisions = [];
  try {
    for (;;) {
      const web = await preview(options);
      const address = web.httpServer.address();
      if (!address || typeof address === "string") {
        await web.close();
        throw Error("No reader port");
      }
      const port = address.port;
      if (!readerPorts.has(port)) {
        readerPorts.add(port);
        return { web, port };
      }
      collisions.push(web);
    }
  } finally {
    await Promise.all(collisions.map((site) => site.close()));
  }
}

export async function ownerPreview(
  usePublicNetwork = false,
  readerDirectory = "dist",
  releasedService?: string,
  releasedPassages = false,
  devices?: {
    tailnet: Tailnet;
    transport: typeof fetch;
    role?: "home" | "laptop";
    descriptionRequest?: import("../../service/description-inbox.ts").DescriptionScope;
    peerTransport?: import("../../service/replica-link.ts").Send;
  },
) {
  const directory = mkdtempSync(join(tmpdir(), "reading-box-owner-"));
  const publisherSite = await publisher();
  addNotebook(publisherSite);
  const testSource = example.replace("/feed", "/journal");
  publisherSite.routes.set("/journal", {
    body: rss(
      item("old", "/old", "First dispatch", "2026-11-01") +
        item("edit", "/edit", "Second dispatch", "2026-11-02"),
    ),
  });
  publisherSite.routes.set("/feeds/atom.xml", {
    body: fixture("debian-election.atom"),
  });
  publisherSite.routes.set("/feed", { body: fixture("substack.rss") });
  publisherSite.routes.set("/briefs", {
    body: '<feed xmlns="http://www.w3.org/2005/Atom"><title>Press desk</title><link rel="license" href="https://creativecommons.org/licenses/by/4.0/"/><entry><id>excerpt</id><title>Short bulletin</title><link href="/brief"/><summary>Published excerpt.</summary></entry><entry><id>uncertain</id><title>Unverified dispatch</title><link href="/dispatch"/><content>Text with no original comparison.</content></entry></feed>',
  });
  const reserve = createServer().listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const addr = reserve.address();
  if (!addr || typeof addr === "string") throw Error("No test port");
  const apiPort = addr.port;
  const { web, port } = await isolatedReader({
    configFile: false,
    plugins: devices ? [privateReader(devices.tailnet)] : [],
    root: resolve("."),
    build: { outDir: readerDirectory },
    logLevel: "silent",
    preview: {
      host: "127.0.0.1",
      port: 0,
      ...(devices && { allowedHosts: [devices.tailnet.host], cors: false }),
      proxy: {
        [feedProxyPath]: {
          target: "http://127.0.0.1:" + apiPort,
          changeOrigin: false,
        },
      },
    },
  }).finally(() => new Promise<void>((r) => reserve.close(() => r())));
  let now = Date.now(),
    passagesOnly = releasedPassages,
    privateBeta: BetaOptions | undefined,
    localQwen: { transport: typeof fetch } | undefined = devices,
    db: Catalog,
    service: ReturnType<typeof feedApp> | undefined;
  async function start() {
    const Database = releasedService
      ? ((
          await import(
            pathToFileURL(join(releasedService, "service/catalog.ts")).href
          )
        ).Catalog as typeof Catalog)
      : Catalog;
    const makeApp = releasedService
      ? ((
          await import(
            pathToFileURL(join(releasedService, "service/app.ts")).href
          )
        ).feedApp as typeof feedApp)
      : feedApp;
    db = new Database(join(directory, "feeds.sqlite"));
    const proofs = readProofs(directory);
    db.reconcileProofs(proofs);
    service = makeApp(db, {
      readerPort: port,
      tailnet: devices?.role === "laptop" ? undefined : devices?.tailnet,
      descriptionRequest: devices?.descriptionRequest,
      hybrid: devices?.role
        ? { owner: "local", host: devices.tailnet.host, role: devices.role }
        : undefined,
      peerTransport: devices?.peerTransport,
      passagesOnly,
      privateBeta,
      localQwen,
      proofs,
      ...(!usePublicNetwork && {
        proofs: new Map([...proofs, riverProof]),
        now: () => now,
        jitter: () => 0,
        download: publisherSite.download,
      }),
    });
    await service.app.listen({ port: apiPort, host: "127.0.0.1" });
    if (!service.replica?.laptop) service.poller.start();
  }
  const stop = async () => {
    if (service) {
      await service.app.close();
      service = undefined;
    }
  };
  await start();
  return {
    port,
    url: "http://localhost:" + port,
    testSource,
    catalog: () => db,
    backend: () => service!,
    publisher: publisherSite,
    start,
    stop,
    async upgradeService(
      advanceClock = false,
      usePassages = false,
      beta?: BetaOptions,
      qwen?: { transport: typeof fetch },
    ) {
      await stop();
      if (advanceClock) now += INTERVAL + 1;
      releasedService = undefined;
      passagesOnly = usePassages;
      privateBeta = beta;
      localQwen = qwen;
      await start();
    },
    setNotebookPageStatus(status: 200 | 403 | 503) {
      if (status === 200) addNotebook(publisherSite);
      else {
        now += 60001; // Expire the last successful page check.
        publisherSite.routes.set("/river", { status });
      }
    },
    async code(laptop = false) {
      const result = await service!.app.inject({
        method: "POST",
        url: laptop ? "/api/browser/laptop-code" : "/api/browser/codes",
        headers: { authorization: "Bearer " + db.credential("local") },
      });
      return result.json().code as string;
    },
    // Deliver a subsequent issue after an initial subscription snapshot.
    async deliverJournal(body: string) {
      now += INTERVAL + 1;
      publisherSite.routes.set("/journal", { body });
      await service!.poller.refresh("local", db.find("local", testSource)!.id);
    },
    rollover() {
      publisherSite.routes.set("/journal", {
        body: rss(
          item("edit", "/edit", "Second dispatch, corrected", "2026-11-02") +
            item("later", "/later", "New while closed", "2026-11-04"),
        ),
      });
      now += INTERVAL + 1;
    },
    observed() {
      return db.articles("local", 100).items.map((a) => a.title as string);
    },
    pageEvidence(url: string) {
      const row = db.db
        .prepare(
          "SELECT a.id FROM articles a JOIN feeds f ON f.id=a.feed_id WHERE f.owner=? AND json_extract(a.metadata,'$.url')=?",
        )
        .get("local", url);
      if (!row) return undefined;
      const a = db.article("local", String(row.id));
      return {
        revision: a.revision as string,
        coverage: a.coverage,
        reason: a.reason,
        pageCandidate: a.pageCandidate,
      };
    },
    async publicEdition() {
      const id = db.find("local", debianReview.feed)!.id;
      const rows = db.db
        .prepare("SELECT id FROM articles WHERE feed_id=?")
        .all(id);
      return {
        count: rows.length,
        article: rows
          .map((r) => db.article("local", String(r.id)))
          .find((a) => a.url === debianReview.article),
      };
    },
    async close() {
      await stop();
      await web.close();
      await publisherSite.close();
      rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
