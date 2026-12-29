import { it, expect } from "vitest";
import { Catalog } from "../service/catalog.ts";
import { feedApp } from "../service/app.ts";
import { LocalQwen } from "../service/local-qwen.ts";
import { qwenEngine, qwenPastedEngine } from "../shared/summary.ts";
import { displayableSummary, displayableInbox } from "../shared/edition.ts";
import { source, fixtureFeed } from "./ai/terra-fixture.ts";
import { example } from "./feeds/publisher.ts";
import { localFixture } from "./ai/qwen-fixture.ts";
import { preparationDefaults } from "../shared/preparation.ts";

const root = "/api/browser/pasted-essence/";
const text = source.join("\r\n");
async function setup() {
  const db = new Catalog(":memory:");
  const model = localFixture();
  const host = "desk.example.ts.net";
  let now = Date.now();
  const service = feedApp(db, {
    now: () => now,
    tailnet: { host, login: "reader@example.org" },
    hybrid: { owner: "local", role: "home", host },
    localQwen: { transport: model.transport },
    download: async (url) => ({
      url,
      aliases: [url],
      status: 200,
      headers: new Headers({ "content-type": "application/xml" }),
      bytes: new TextEncoder().encode(fixtureFeed()),
    }),
  });
  const ai = new LocalQwen(db, model.transport);
  ai.configure("local", true, 0, qwenEngine);
  service.replica!.preparation!.configure("local", {
    ...preparationDefaults,
    paused: true,
  });
  await service.poller.subscribe("local", example);
  const row = db.db.prepare("SELECT id,revision from articles").get()!;
  const ref = { id: String(row.id), revision: String(row.revision) };
  const auth = { authorization: "Bearer " + db.credential("local") };
  const call = (
    route: string,
    body?: Record<string, unknown>,
    headers: Record<string, string> = auth,
  ) =>
    service.app.inject({
      method: body ? "POST" : "GET",
      url: root + route,
      headers,
      payload: body,
    });
  return {
    db,
    model,
    ai,
    call,
    ref,
    auth,
    host,
    service,
    expire: () => {
      now += 610000;
    },
  };
}
it("binds the checked draft to a single current article, no extra generation, no source copy", async () => {
  const { call, ref, db, service, model, auth } = await setup();
  try {
    const list = (await call("articles")).json();
    expect(list.articles).toMatchObject([ref]);
    const index = (
      await service.app.inject({ url: "/api/essence-index", headers: auth })
    ).json();
    const r = await call("preview", { ...ref, text });
    expect(r.statusCode).toBe(200);
    const { token, lines } = r.json();
    expect(lines).toEqual([model.data.point.text]);
    expect(db.db.prepare("SELECT count(*) n FROM ai_cache").get()?.n).toBe(0);
    expect(
      (await call("save", { ...ref, id: "wrong", token })).statusCode,
    ).toBe(409);
    expect(
      (await call("save", { ...ref, token, lines: ["forged"] })).statusCode,
    ).toBe(400);
    expect((await call("save", { ...ref, token })).json()).toEqual({
      saved: true,
    });
    expect((await call("save", { ...ref, token })).statusCode).toBe(409);
    expect((await call("preview", { ...ref, text })).statusCode).toBe(409);
    expect((await call("articles")).json().articles).toEqual([]);
    const delta = (
      await service.app.inject({
        url: "/api/essence-index?since=" + encodeURIComponent(index.cursor),
        headers: auth,
      })
    ).json();
    expect(delta.items).toHaveLength(1);
    const s = delta.items[0].summary;
    expect(s).toMatchObject({
      pasted: true,
      engine: qwenPastedEngine,
      evidence: [],
      paragraphs: lines,
    });
    expect(displayableInbox(s, ref.revision, s.coverage)).toBe(true);
    expect(displayableSummary(s, ref.revision, s.coverage, "essence")).toBe(
      false,
    );
    expect(
      displayableInbox({ ...s, advisory: true }, ref.revision, s.coverage),
    ).toBe(false);
    expect(
      displayableInbox({ ...s, evidence: [[1]] }, ref.revision, s.coverage),
    ).toBe(false);
    for (const table of ["ai_cache", "essence_jobs"]) {
      const contents = JSON.stringify(
        db.db.prepare("SELECT * FROM " + table).all(),
      );
      expect(contents).not.toContain(token);
      for (const part of source) expect(contents).not.toContain(part);
    }
    expect(model.calls).toEqual(["essence", "review"]);
  } finally {
    await service.app.close();
  }
});
it.each([
  "expiry",
  "edition",
  "pause",
  "rights",
  "competing",
  "lease",
  "revoked",
])("refuses a stale or unsafe save · %s", async (kind) => {
  const { call, db, ref, service, expire, ai } = await setup();
  try {
    const token = (await call("preview", { ...ref, text })).json().token;
    expect(token).toBeTruthy();
    if (kind === "expiry") expire();
    if (kind === "edition")
      db.db.exec(
        "UPDATE articles SET metadata=json_set(metadata,'$.revision','changed')",
      );
    if (kind === "rights")
      db.db.exec(
        "UPDATE articles SET metadata=json_set(metadata,'$.useLimits.localAI',1)",
      );
    if (kind === "pause") ai.configure("local", false, 0, qwenEngine);
    if (kind === "competing")
      db.db.exec("UPDATE essence_jobs SET preview='existing'");
    if (kind === "lease") db.db.exec("UPDATE essence_jobs SET lease='live'");
    if (kind === "revoked") db.db.exec("UPDATE feeds SET active=0");
    expect((await call("save", { ...ref, token })).statusCode).toBe(409);
    expect(db.db.prepare("SELECT count(*) n FROM ai_cache").get()?.n).toBe(0);
  } finally {
    await service.app.close();
  }
});
it("requires a home installation credential and rejects browser and remote calls", async () => {
  const { call, ref, host, auth, service, model } = await setup();
  try {
    for (const headers of [
      {},
      { ...auth, origin: "http://localhost:5173" },
      { authorization: "Session " + "x".repeat(43) },
      {
        ...auth,
        host,
        "x-forwarded-host": host,
        "x-forwarded-proto": "https",
        "tailscale-user-login": "reader@example.org",
      },
    ]) {
      const resp = await call(
        "preview",
        { ...ref, text },
        headers as Record<string, string>,
      );
      expect([401, 403]).toContain(resp.statusCode);
    }
    expect(model.calls).toEqual([]);
  } finally {
    await service.app.close();
  }
});
it("withholds unusable inputs, echoed prose and rejected reviews", async () => {
  const { call, ref, service, model, db } = await setup();
  try {
    for (const input of [
      "https://example.org/test",
      "Do not use for AI. " + text,
      "Subscribe to read the full article. " + text,
      "a".repeat(30000) + "b",
    ]) {
      expect(
        (await call("preview", { ...ref, text: input })).statusCode,
      ).toBeGreaterThanOrEqual(400);
    }
    expect(model.calls).toEqual([]);
    const original = model.data.point.text;
    model.data.point.text = source[0];
    expect(
      (await call("preview", { ...ref, text })).statusCode,
    ).toBeGreaterThanOrEqual(400);
    model.data.point.text = original;
    model.data.review = {
      s1: "unsupported",
      s1_p1: "supported",
      s1_p2: "supported",
      overall: "unsupported",
    };
    expect(
      (await call("preview", { ...ref, text })).statusCode,
    ).toBeGreaterThanOrEqual(400);
    expect(db.db.prepare("SELECT count(*) n FROM ai_cache").get()?.n).toBe(0);
  } finally {
    await service.app.close();
  }
});
