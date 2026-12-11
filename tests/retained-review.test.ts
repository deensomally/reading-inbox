import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { PrivateBeta } from "../service/private-beta.ts";
import { Catalog } from "../service/catalog.ts";
import { parseFeed } from "../service/parser.ts";
import {
  deleteDiagnostic,
  inspectDiagnostic,
  replayDiagnostic,
} from "../service/beta-diagnostics.ts";
import { IncompleteDispatch } from "../service/terra.ts";
import {
  lead,
  rejectedUnderstanding,
  unverifiedFeed,
} from "./ai/retained-fixture.ts";
import { fixtureTransport, soundReview, source } from "./ai/terra-fixture.ts";

const owner = "local";
let c: Catalog,
  dir: string,
  fixture: Awaited<ReturnType<typeof rejectedUnderstanding>>;
const reopen = () => {
  c.close();
  c = new Catalog(join(dir, "feeds.sqlite"));
};
beforeEach(async () => {
  vi.stubEnv("READING_BOX_AI_CAP_CENTS", "25");
  vi.stubEnv("OPENAI_API_KEY", "");
  dir = mkdtempSync(join(tmpdir(), "rb-review-"));
  c = new Catalog(join(dir, "feeds.sqlite"));
  const url = "https://publisher.example.org/journal";
  c.subscribe(
    owner,
    {
      url,
      aliases: [url],
      etag: null,
      modified: null,
      freshness: null,
      noStore: false,
      parsed: parseFeed(unverifiedFeed, url),
    },
    Date.now(),
    0,
  );
  fixture = await rejectedUnderstanding(c);
});
afterEach(() => {
  vi.unstubAllEnvs();
  c.close();
  rmSync(dir, { recursive: true, force: true });
});
const plan = () =>
  new PrivateBeta(c, { key: () => undefined }).reviewPlan(
    owner,
    fixture.generation,
    fixture.held,
  );
const run = (stub: ReturnType<typeof fixtureTransport>, fingerprint: string) =>
  new PrivateBeta(c, stub).reviewRetained(
    owner,
    fixture.generation,
    fixture.held,
    fingerprint,
  );

it("plans without a key, changes only the scope, and reopens the grounded result while paused", async () => {
  const { generation, held, id, revision, brief } = fixture;
  const original = inspectDiagnostic(c, generation);
  const bound = plan();
  const child = spawnSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "--experimental-sqlite",
      "service/diagnostic-cli.ts",
      "review-plan",
      String(generation),
      String(held),
    ],
    { encoding: "utf8", env: { ...process.env, READING_BOX_DATA_DIR: dir } },
  );
  expect(child.status, child.stderr).toBe(0);
  expect(JSON.parse(child.stdout)).toEqual(bound);
  expect(child.stdout).not.toContain(source[0]);
  expect(bound).toMatchObject({ revision, calls: 1, phase: "source_review" });
  expect(bound.combined).toBe(bound.maximum + Number(original.ledger.micros));
  expect(bound.combined).toBeLessThanOrEqual(bound.ceiling);
  const before = new PrivateBeta(c, {}).settings(owner);
  reopen();
  const stub = fixtureTransport();
  const { usage, verdict, micros } = await run(stub, bound.fingerprint);
  expect(verdict).toBe("supported");
  expect(stub.wires).toHaveLength(1);
  expect(stub.wires[0]).toMatchObject({
    store: false,
    text: { format: { name: "source_review" } },
  });
  const review = inspectDiagnostic(c, usage);
  expect(replayDiagnostic(review)).toEqual(review.outcome);
  expect(inspectDiagnostic(c, generation)).toEqual(original);
  expect(review.request.recovery).toMatchObject({
    generation,
    before: "In the excerpt",
    after: "In the available text",
  });
  const draft = JSON.parse(original.response!.final.raw).answer.paragraphs;
  expect(review.request.review!.packet.evidence).toEqual(
    draft.map((p: { evidence: unknown }) => p.evidence),
  );
  reopen();
  const reader = new PrivateBeta(c, { key: () => undefined });
  const cached = await reader.request(owner, id, revision, "understanding");
  expect(cached).toMatchObject({
    coverage: "unverified",
    paragraphs: [lead, draft[1].text],
    evidence: [[1], [2, 3]],
  });
  expect(cached.advisory).toBeUndefined();
  expect(await reader.request(owner, id, revision, "brief")).toEqual(brief);
  expect(reader.settings(owner)).toMatchObject({
    enabled: false,
    capCents: 25,
    reservedMicros: before.reservedMicros,
    estimatedMicros: before.estimatedMicros + micros,
    beta: { pending: 0, keyPresent: false },
  });
  expect(() => plan()).toThrow(/cached/);
  c.applyPublisherTerms(
    new Map([["https://publisher.example.org", "no-retention"]]),
  );
  expect(c.db.prepare("SELECT count(*) n FROM beta_diagnostics").get()!.n).toBe(
    0,
  );
  expect(
    c.db.prepare("SELECT state FROM ai_usage WHERE id=?").get(held)!.state,
  ).toBe("reserved");
});

it.each([
  "unsupported",
  "uncertain",
  "invalid",
  "timeout",
  "declined",
  "interrupted",
])(
  "consumes exactly one review across concurrent calls, diagnostic deletion and restart (%s)",
  async (mode) => {
    const { fingerprint, maximum } = plan();
    let observed;
    const stub = fixtureTransport((w) => {
      observed = c.db
        .prepare(
          "SELECT u.state,u.micros,d.phase FROM ai_usage u JOIN beta_diagnostics d ON d.usage_id=u.id ORDER BY u.id DESC LIMIT 1",
        )
        .get();
      if (mode === "timeout")
        throw new IncompleteDispatch("provider_idle_timeout");
      if (mode === "interrupted") throw Error("Simulated disconnect");
      if (mode === "declined") return new Response("", { status: 429 });
      const result = soundReview(w);
      if (mode === "invalid") result.units = [];
      else result.units[0].claims[0].status = mode;
      return result;
    });
    const result = run(stub, fingerprint);
    const duplicate = expect(run(stub, fingerprint)).rejects.toThrow(
      /consumed/,
    );
    if (["timeout", "declined", "interrupted"].includes(mode))
      await expect(result).rejects.toThrow();
    else expect((await result).verdict).toBe(mode);
    await duplicate;
    expect(observed).toEqual({
      state: "reserved",
      micros: maximum,
      phase: "review",
    });
    const row = c.db
      .prepare("SELECT id,state FROM ai_usage ORDER BY id DESC LIMIT 1")
      .get()!;
    expect(row.state).toBe(
      mode === "declined"
        ? "released"
        : ["timeout", "interrupted"].includes(mode)
          ? "reserved"
          : "settled",
    );
    const hit = c.db
      .prepare(
        "SELECT result FROM ai_cache WHERE json_extract(result,'$.depth')='understanding'",
      )
      .get();
    if (mode === "uncertain")
      expect(JSON.parse(String(hit!.result)).advisory).toBe(true);
    else expect(hit).toBeUndefined();
    deleteDiagnostic(c, Number(row.id));
    reopen();
    await expect(run(stub, fingerprint)).rejects.toThrow();
    expect(stub.wires.map((w) => w.text.format.name)).toEqual([
      "source_review",
    ]);
  },
);

it.each([
  "binding",
  "permission",
  "reservation",
  "budget",
  "enabled",
  "expired",
  "deleted",
  "receipt",
  "changed draft",
  "changed source",
  "wrong passage",
  "invented quotation",
  "coverage claim",
])("refuses %s before reservation", async (mode) => {
  const { generation, held } = fixture;
  const { fingerprint } = plan();
  const stub = fixtureTransport();
  const count = () => c.db.prepare("SELECT count(*) n FROM ai_usage").get()!.n;
  const initial = count();
  if (mode === "permission")
    c.db.exec(
      "UPDATE articles SET metadata=json_set(metadata,'$.permissions.externalAI',json('false'),'$.permissions.externalReviewable',json('false'))",
    );
  if (mode === "reservation")
    c.db
      .prepare("UPDATE ai_usage SET state='released',micros=0 WHERE id=?")
      .run(held);
  if (mode === "budget")
    c.db.prepare("UPDATE ai_usage SET micros=249999 WHERE id=?").run(held);
  if (mode === "enabled") c.db.exec("UPDATE beta_preferences SET enabled=1");
  if (mode === "expired") {
    c.db.exec("UPDATE beta_diagnostics SET created=0");
    reopen();
  }
  if (mode === "deleted") deleteDiagnostic(c, generation);
  if (mode === "receipt")
    c.db
      .prepare("UPDATE ai_receipts SET reference='other' WHERE usage_id=?")
      .run(generation);
  if (mode === "changed source")
    c.db
      .prepare(
        "UPDATE beta_diagnostics SET request=json_set(request,'$.input.passages[0].text','changed') WHERE usage_id=?",
      )
      .run(generation);
  if (
    [
      "changed draft",
      "wrong passage",
      "invented quotation",
      "coverage claim",
    ].includes(mode)
  ) {
    const response = inspectDiagnostic(c, generation).response!;
    const draft = JSON.parse(response.final.raw);
    const p = draft.answer.paragraphs[0];
    if (mode === "changed draft") p.text = p.text.replace("Monday", "Tuesday");
    if (mode === "wrong passage") p.evidence[0].id = 2;
    if (mode === "invented quotation")
      p.evidence[0].quote = "Three gauges recorded lower water.";
    if (mode === "coverage claim") p.text += " This article is complete.";
    response.final.raw = JSON.stringify(draft);
    c.db
      .prepare("UPDATE beta_diagnostics SET response=? WHERE usage_id=?")
      .run(JSON.stringify(response), generation);
  }
  if (!["binding", "changed draft"].includes(mode))
    expect(() => plan()).toThrow();
  await expect(
    run(stub, mode === "binding" ? "0".repeat(64) : fingerprint),
  ).rejects.toThrow();
  expect(stub.wires).toHaveLength(0);
  expect(count()).toBe(initial);
});

it("keeps the receipt but withholds a result after an in-flight settings change", async () => {
  const { fingerprint } = plan();
  const stub = fixtureTransport((w) => {
    new PrivateBeta(c, {}).configure(owner, false, 24);
    return soundReview(w);
  });
  await expect(run(stub, fingerprint)).rejects.toThrow(/paused|changed/);
  const last = c.db
    .prepare("SELECT id,state FROM ai_usage ORDER BY id DESC LIMIT 1")
    .get()!;
  expect(last.state).toBe("settled");
  expect(inspectDiagnostic(c, Number(last.id)).response?.receipt).toBeDefined();
  expect(c.db.prepare("SELECT count(*) n FROM ai_cache").get()!.n).toBe(1);
  new PrivateBeta(c, {}).configure(owner, false, 25);
  expect(() => plan()).toThrow(/consumed/);
  expect(stub.wires).toHaveLength(1);
});
