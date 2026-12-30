import { expect, it } from "vitest";
import { Catalog } from "../service/catalog.ts";
import { feedApp } from "../service/app.ts";
import { LocalQwen } from "../service/local-qwen.ts";
import { qwenEngine, qwenMailEngine } from "../shared/summary.ts";
import { preparationDefaults } from "../shared/preparation.ts";
import { PublisherRecovery } from "../service/publisher-recovery.ts";
import { GmailWorker } from "../service/gmail-worker.ts";
import {
  gmail,
  MissingLabel,
  exchange,
  Reconnect,
} from "../service/gmail-api.ts";
import { newsletter } from "../service/newsletter.ts";
import { displayableInbox, displayableSummary } from "../shared/edition.ts";
import { localFixture } from "./ai/qwen-fixture.ts";
import { mailFixture, part, paragraphs } from "./ai/gmail-fixture.ts";
import { fixtureFeed } from "./ai/terra-fixture.ts";
import { example, rss } from "./feeds/publisher.ts";
import { stopped } from "../service/preparation-store.ts";

const host = "desk.example.ts.net",
  owner = "local";
export const emptyFeed = rss(
  "<item><guid>inlet</guid><title>Inlet report</title><link>/inlet</link></item>",
);
async function setup(
  body = emptyFeed,
  header = "",
  alternate?: (url: string) => string,
) {
  const db = new Catalog(":memory:"),
    model = localFixture(),
    mail = mailFixture();
  const service = feedApp(db, {
    hybrid: { owner, host, role: "home" },
    tailnet: { host, login: "reader@example.org" },
    localQwen: { transport: model.transport },
    download: async (url, _, purpose) => ({
      url,
      aliases: [url],
      status: 200,
      headers: new Headers({
        "content-type":
          url.endsWith("/") && purpose === "publisher"
            ? "text/html"
            : "application/xml",
        "cache-control": purpose === "publisher" ? "" : header,
      }),
      bytes: new TextEncoder().encode(
        purpose === "publisher" && alternate ? alternate(url) : body,
      ),
    }),
  });
  const ai = new LocalQwen(db, model.transport);
  ai.configure(owner, true, 0, qwenEngine);
  const prep = service.replica!.preparation!;
  prep.configure(owner, { ...preparationDefaults, continuous: true });
  const recovery = alternate
    ? new PublisherRecovery(db, owner, service.poller)
    : undefined;
  await service.poller.subscribe(owner, example);
  const row = db.db.prepare("SELECT id,revision FROM articles").get()!;
  const worker = () =>
    new GmailWorker(db, owner, ai, mail.store, mail.transport, recovery);
  return {
    db,
    model,
    mail,
    ai,
    worker,
    service,
    prep,
    row,
    fail() {
      db.db
        .prepare("UPDATE essence_jobs SET due=?,reason='invalid_summary'")
        .run(stopped);
      db.db.exec(
        "INSERT OR REPLACE INTO continuous_failures SELECT article_id,change_seq FROM essence_jobs",
      );
    },
  };
}
it.each(["headline", "retained"])(
  "fills a genuine gap once from Gmail · %s",
  async (kind) => {
    const { db, model, mail, worker, service, prep, row, fail } = await setup(
      kind === "retained"
        ? fixtureFeed("Inlet report", ["A report about water."])
        : emptyFeed,
    );
    try {
      await worker().scan();
      expect(mail.calls).toEqual([]);
      if (kind === "headline") await prep.work();
      else fail();
      await worker().scan();
      expect(mail.calls).toEqual([
        "token",
        "labels",
        "list",
        "metadata",
        "full",
        "labels",
        "minimal",
      ]);
      expect(model.calls).toEqual(["essence", "review", "review"]);
      const headers = { authorization: "Bearer " + db.credential(owner) };
      const response = await service.app.inject({
        url: "/api/essence-index",
        headers,
      });
      const s = response.json().items[0]?.summary;
      expect(s).toMatchObject({
        engine: qwenMailEngine,
        newsletter: true,
        paragraphs: [model.data.point.text],
        revision: row.revision,
        evidence: [],
      });
      expect(displayableInbox(s, s.revision, s.coverage)).toBe(true);
      expect(displayableSummary(s, s.revision, s.coverage, "essence")).toBe(
        false,
      );
      expect(
        displayableInbox({ ...s, pasted: true }, s.revision, s.coverage),
      ).toBe(false);
      expect(
        displayableInbox({ ...s, evidence: [[1]] }, s.revision, s.coverage),
      ).toBe(false);
      expect(displayableInbox(s, "old", s.coverage)).toBe(false);
      await worker().scan();
      await prep.work();
      expect(model.calls).toHaveLength(3);
      expect(mail.calls).toHaveLength(7);
      for (const table of [
        "changes",
        "articles",
        "ai_cache",
        "essence_jobs",
        "settings",
      ]) {
        const values = JSON.stringify(
          db.db.prepare("SELECT * FROM " + table).all(),
        );
        for (const secret of [
          ...paragraphs,
          mail.grant.client_secret,
          mail.msg.id,
          mail.grant.refresh_token,
          "editor@publisher.example.org",
        ])
          expect(values).not.toContain(secret);
      }
      expect(db.db.prepare("SELECT count(*) n FROM articles").get()?.n).toBe(1);
    } finally {
      await service.app.close();
    }
  },
);
it.each([
  "paused",
  "disabled",
  "laptop",
  "feed pause",
  "withdrawn",
  "rights",
  "lease",
  "manual",
  "subscriber",
  "newer",
  "inactive",
  "no grant",
])("does not touch Gmail · %s", async (kind) => {
  const { db, ai, service, mail, worker, fail, prep } = await setup();
  try {
    fail();
    if (kind === "paused")
      prep.configure(owner, {
        ...preparationDefaults,
        continuous: true,
        paused: true,
      });
    if (kind === "disabled") ai.configure(owner, false, 0, qwenEngine);
    if (kind === "laptop")
      db.db.exec(
        "UPDATE settings SET value=json_set(value,'$.role','laptop') WHERE name='hybrid-installation'",
      );
    if (kind === "feed pause") db.db.exec("UPDATE feeds SET paused=1");
    if (kind === "withdrawn")
      db.db.exec(
        "UPDATE articles SET metadata=json_set(metadata,'$.withdrawn',1)",
      );
    if (kind === "rights")
      db.db.exec(
        "UPDATE articles SET metadata=json_set(metadata,'$.useLimits.localAI',1)",
      );
    if (kind === "lease") db.db.exec("UPDATE essence_jobs SET lease='another'");
    if (kind === "manual")
      db.db.exec("UPDATE essence_jobs SET preview='exists'");
    if (kind === "subscriber")
      db.db.exec(
        "UPDATE articles SET metadata=json_set(metadata,'$.subscriberOnly',1)",
      );
    if (kind === "newer")
      db.db.exec("UPDATE essence_jobs SET change_seq=change_seq+1");
    if (kind === "inactive") db.db.exec("UPDATE feeds SET active=0");
    if (kind === "no grant") mail.store.current = () => "";
    await worker().scan();
    expect(mail.calls).toEqual([]);
  } finally {
    await service.app.close();
  }
});
it.each(["label", "pause", "changed", "competing", "disconnect", "permission"])(
  "rechecks after generation · %s",
  async (kind) => {
    const { db, service, mail, worker, fail, model } = await setup();
    try {
      fail();
      model.data.change = () => {
        if (kind === "label") mail.msg.labelIds = [];
        if (kind === "disconnect") mail.store.current = () => "";
        if (kind === "pause")
          service.replica!.preparation!.configure(owner, {
            ...preparationDefaults,
            continuous: true,
            paused: true,
          });
        if (kind === "changed")
          db.db.exec(
            "UPDATE articles SET metadata=json_set(metadata,'$.revision','changed')",
          );
        if (kind === "permission")
          db.db.exec(
            "UPDATE articles SET metadata=json_set(metadata,'$.useLimits.copy',1)",
          );
        if (kind === "competing")
          db.db.exec("UPDATE essence_jobs SET preview='existing'");
      };
      await expect(worker().scan()).rejects.toThrow();
      expect(db.db.prepare("SELECT * FROM ai_cache").get()).toBeUndefined();
    } finally {
      await service.app.close();
    }
  },
);
it.each([
  "deleted",
  "renamed",
  "unlabelled",
  "reply",
  "spam",
  "wrong",
  "sent",
  "late",
  "unlisted",
])("fails closed before requesting the body · %s", async (kind) => {
  const { service, mail, worker, fail, model } = await setup();
  try {
    fail();
    if (kind === "deleted") mail.label.id = "Label_recreated";
    if (kind === "renamed") mail.label.name = "Inbox";
    if (kind === "unlabelled") mail.msg.labelIds = [];
    if (kind === "reply")
      mail.headers.push({ name: "In-Reply-To", value: "thread" });
    if (kind === "spam") mail.msg.labelIds!.push("SPAM");
    if (kind === "sent") mail.msg.labelIds!.push("SENT");
    if (kind === "wrong") mail.headers[1].value = "Another title";
    if (kind === "late") mail.msg.internalDate = "1";
    if (kind === "unlisted") mail.headers.shift();
    if (kind === "deleted" || kind === "renamed")
      await expect(worker().scan()).rejects.toBeInstanceOf(MissingLabel);
    else await worker().scan();
    expect(mail.calls).not.toContain("full");
    expect(model.calls).toEqual([]);
  } finally {
    await service.app.close();
  }
});

const target = {
  id: "one",
  seq: 1,
  revision: "1",
  title: "Inlet report",
  date: 123,
  publication: "Field reports",
  url: "https://publisher.example.org/inlet",
};
it("extracts one inline body, dropping hidden content, images, footers and attachments", () => {
  const { msg, headers } = mailFixture(123);
  msg.payload = {
    headers,
    mimeType: "multipart/mixed",
    parts: [
      { ...part("secret file"), filename: "notes.txt" },
      {
        mimeType: "multipart/alternative",
        parts: [
          part("alternate"),
          part(
            "<style>private</style><p hidden>internal</p><img src='https://invalid.example/tracker'>" +
              paragraphs.map((p) => "<p>" + p + "</p>").join("") +
              "<footer>Personal details</footer>",
            "text/html",
          ),
        ],
      },
    ],
  };
  expect(newsletter(msg, [target])?.paragraphs).toEqual(paragraphs);
  expect(newsletter(msg, [target, target])).toBeUndefined();
});
it.each([
  "short",
  "full link",
  "denied",
  "truncated",
  "tracking",
  "subscribers",
  "hidden notice",
  "attachment",
])("rejects inappropriate source text · %s", (kind) => {
  const { msg, headers } = mailFixture(123);
  const extra =
    kind === "denied"
      ? "\nDo not summarise"
      : kind === "truncated"
        ? "…"
        : kind === "full link"
          ? "\nRead the full article"
          : kind === "subscribers"
            ? "\nSubscribe to continue"
            : "";
  if (kind === "tracking") headers[2].value = "unknown@other.example";
  msg.payload = {
    headers,
    ...part(kind === "short" ? "Just a link" : paragraphs.join("\n") + extra),
  };
  if (kind === "hidden notice")
    msg.payload = {
      headers,
      ...part(
        "<p>" + paragraphs.join(" ") + "</p><footer>Do not copy</footer>",
        "text/html",
      ),
    };
  if (kind === "attachment") msg.payload.filename = "article.txt";
  expect(newsletter(msg, [target])).toBeUndefined();
});
it("rejects an empty label before listing messages and refuses a broader grant", async () => {
  const { transport, calls, grant } = mailFixture(),
    signal = new AbortController().signal;
  await expect(
    gmail("test-access", signal, transport).selected(""),
  ).rejects.toBeInstanceOf(MissingLabel);
  expect(calls).toEqual([]);
  await expect(
    exchange(grant, { refresh_token: grant.refresh_token }, signal, async () =>
      Response.json({
        token_type: "Bearer",
        access_token: "wrong",
        scope: "unexpected",
      }),
    ),
  ).rejects.toBeInstanceOf(Reconnect);
});

it.each(["independent", "no ai", "paywall", "storage", "copy"])(
  "keeps response storage separate from the newsletter · %s",
  async (kind) => {
    const note =
      kind === "no ai"
        ? "No AI processing"
        : kind === "paywall"
          ? "Subscribe to read"
          : kind === "storage"
            ? "Do not store"
            : kind === "copy"
              ? "Do not reproduce"
              : "The publisher supplied an introduction.";
    const { db, mail, model, worker, prep, service } = await setup(
      fixtureFeed("Inlet report", [note]),
      "private, no-store",
    );
    try {
      await prep.work();
      await worker().scan();
      expect(db.db.prepare("SELECT body FROM articles").get()?.body).toBe("[]");
      if (kind === "independent") {
        expect(model.calls.filter((c) => c === "essence")).toHaveLength(1);
        expect(JSON.stringify(model.packets)).not.toContain(note);
        expect(
          db.db.prepare("SELECT result FROM ai_cache").get()?.result,
        ).toContain("newsletter");
      } else {
        expect(mail.calls).toEqual([]);
        expect(model.calls).toEqual([]);
      }
    } finally {
      await service.app.close();
    }
  },
);

it("a 204 on an empty list neither reads mail nor blocks a later newsletter", async () => {
  const { db, ai, mail, prep, model, service } = await setup();
  let empty = true;
  const transport: typeof fetch = async (input, init) => {
    const r = await mail.transport(input, init);
    if (empty && new URL(String(input)).pathname.endsWith("/messages"))
      return new Response(null, { status: 204 });
    return r;
  };
  const worker = new GmailWorker(db, owner, ai, mail.store, transport);
  try {
    await prep.work();
    await worker.scan();
    expect(mail.calls).toEqual(["token", "labels", "list"]);
    expect(model.calls).toEqual([]);
    expect(db.db.prepare("SELECT count(*) n FROM ai_cache").get()?.n).toBe(0);
    empty = false;
    await worker.scan();
    await worker.scan();
    expect(model.calls).toEqual(["essence", "review", "review"]);
    expect(db.db.prepare("SELECT count(*) n FROM ai_cache").get()?.n).toBe(1);
    expect(db.db.prepare("SELECT count(*) n FROM articles").get()?.n).toBe(1);
  } finally {
    await worker.stop();
    await service.app.close();
  }
});

it("a missing label response or rejected list is still an error", async () => {
  const mail = mailFixture();
  const signal = AbortSignal.timeout(5000);
  const empty = new Response(null, { status: 204 });
  await expect(
    gmail("test-access", signal, async () => empty).selected(mail.label.id),
  ).rejects.toThrow();
  const rejected: typeof fetch = async (input, init) =>
    new URL(String(input)).pathname.endsWith("/messages")
      ? new Response(null, { status: 403 })
      : mail.transport(input, init);
  await expect(
    gmail("test-access", signal, rejected).selected(mail.label.id),
  ).rejects.toThrow();
});

const discovery =
  '<head><link rel="alternate" type="application/rss+xml" href="/direct.xml"></head>';
it.each(["publisher", "description"] as const)(
  "prepares %s ahead of mail, without changing the article or needing a browser",
  async (kind) => {
    const calls: string[] = [];
    const { db, worker, mail, model, service, prep, row } = await setup(
      fixtureFeed(),
      "no-store",
      (url) => {
        calls.push(url);
        return url.endsWith("/")
          ? discovery
          : kind === "publisher"
            ? fixtureFeed()
            : fixtureFeed("Another story");
      },
    );
    const runner = worker();
    try {
      await prep.work();
      await runner.scan();
      expect(calls).toEqual([
        "https://publisher.example.org/",
        "https://publisher.example.org/direct.xml",
      ]);
      expect(mail.calls).toEqual([]);
      const headers = { authorization: "Bearer " + db.credential(owner) };
      const response = await service.app.inject({
        url: "/api/essence-index",
        headers,
      });
      const saved = response.json().items[0]?.summary;
      expect(saved).toMatchObject({
        revision: row.revision,
        paragraphs: [model.data.point.text],
        recovered: kind,
        evidence: [],
      });
      expect(
        displayableInbox(saved, row.revision as string, saved.coverage),
      ).toBe(true);
      expect(
        displayableInbox(
          { ...saved, newsletter: true },
          saved.revision,
          saved.coverage,
        ),
      ).toBe(false);
      expect(
        displayableSummary(saved, saved.revision, saved.coverage, "essence"),
      ).toBe(false);
      expect(db.db.prepare("SELECT id,revision FROM articles").all()).toEqual([
        row,
      ]);
      expect(
        db.db.prepare("SELECT body_bytes FROM articles").get()?.body_bytes,
      ).toBe(0);
      await runner.scan();
      await worker().scan();
      expect(model.calls.filter((x) => x === "essence")).toHaveLength(1);
      expect(calls).toHaveLength(2);
    } finally {
      await runner.stop();
      await service.app.close();
    }
  },
);
it.each(["wrong", "foreign", "withdrawal", "ambiguous", "restricted"] as const)(
  "does not trust a %s secondary source or repeat discovery after a restart",
  async (kind) => {
    const calls: string[] = [];
    const { db, mail, model, service, prep, worker } = await setup(
      emptyFeed,
      "no-store",
      (url) => {
        calls.push(url);
        if (url.endsWith("/"))
          return kind === "foreign"
            ? discovery.replace(
                "/direct",
                "https://unrelated.example.org/direct",
              )
            : discovery;
        if (kind === "ambiguous")
          return fixtureFeed().replace(
            "</channel>",
            "<item><guid>duplicate</guid><link>/inlet</link><title>Inlet report</title></item></channel>",
          );
        if (kind === "restricted")
          return fixtureFeed().replace(
            "<channel>",
            "<channel><copyright>noai</copyright>",
          );
        if (kind === "withdrawal")
          return fixtureFeed().replace(
            "<item>",
            '<deleted-entry xmlns="http://purl.org/atompub/tombstones/1.0" ref="inlet"/><item>',
          );
        return fixtureFeed("Other title");
      },
    );
    try {
      await prep.work();
      mail.store.current = () => "";
      await worker().scan();
      const initial = calls.length;
      expect(initial).toBeGreaterThan(0);
      expect(
        calls.every((u) => new URL(u).origin === new URL(example).origin),
      ).toBe(true);
      await worker().scan();
      expect(calls).toHaveLength(initial);
      for (let i = 0; i < 4; i++) {
        db.db.exec("UPDATE publisher_attempts SET due=0");
        await worker().scan();
      }
      expect(
        db.db.prepare("SELECT attempts FROM publisher_attempts").get()
          ?.attempts,
      ).toBe(3);
      expect(model.calls).toEqual([]);
    } finally {
      await service.app.close();
    }
  },
);
