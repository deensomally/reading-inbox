/* global process, Buffer, AbortSignal, URL, Headers, TextEncoder */
// Standalone readings are disposable. Only the authenticated home service can save an Essence.
import { localReading, fitsEssence } from "../service/qwen.ts";
import {
  privateUses,
  paywallText,
  storageBan,
} from "../service/private-policy.ts";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { request } from "node:http";
import { publicUrl } from "../service/network.ts";
import { localCredential } from "../service/catalog.ts";
import { homedir } from "node:os";

const rejected = (message) => ({ ok: false, message });
function offlineOnly() {
  const settings = JSON.parse(
    readFileSync(join(homedir(), ".ollama", "server.json"), "utf8").replace(
      /^\uFEFF/,
      "",
    ),
  );
  if (settings.disable_ollama_cloud !== true) throw Error("local");
}
async function readPaste(text, depth, transport) {
  if (!["essence", "brief"].includes(depth))
    return rejected("Choose Essence or Brief.");
  const paragraphs = text
    .split(/\r\n?|\n/)
    .map((x) => x.trim())
    .filter(Boolean);
  if (
    !paragraphs.length ||
    !/\p{L}/u.test(text.replace(/https?:\/\/\S+/gi, ""))
  )
    return rejected(
      "Paste the words you want to read. Links are never opened.",
    );
  if (paragraphs.length > 240 || Buffer.byteLength(text) > 30000)
    return rejected("Please select a shorter passage. No text was cut off.");
  const limits = privateUses(true, null, "", text);
  if (
    !limits.summarise ||
    !limits.copy ||
    paywallText.test(text) ||
    storageBan.test(text)
  )
    return rejected(
      "This selection has an access or reuse notice. It was left unprocessed.",
    );
  const a = {
    id: "manual",
    revision: "transient",
    coverage: "excerpt",
    paragraphs,
    title: "",
    author: null,
    publication: "",
    permissions: {
      ...limits,
      retain: false,
      externalAI: false,
      externalReviewable: false,
    },
  };
  if (!fitsEssence(a))
    return rejected("Please select a shorter passage. No text was cut off.");
  try {
    const draft = await localReading(a, depth, {
      signal: AbortSignal.timeout(140000),
      guard: transport ? () => {} : offlineOnly,
      transport,
    });
    if (
      draft.advisory ||
      !draft.paragraphs?.length ||
      !draft.evidence?.flat().length
    )
      return rejected(
        "The source check was inconclusive. No summary displayed.",
      );
    const refs = [...new Set(draft.evidence.flat())].sort((x, y) => x - y);
    if (
      !refs.every((i) => Number.isInteger(i) && i > 0 && i <= paragraphs.length)
    )
      return rejected("A passage reference could not be verified.");
    return { ok: true, lines: draft.paragraphs, passages: refs };
  } catch (e) {
    if (e?.code === "source_limit")
      return rejected("Please select a shorter passage. No text was cut off.");
    if (
      ["unsupported_claim", "invalid_summary", "invalid_review"].includes(
        e?.code,
      ) ||
      e?.name === "InvalidSummary"
    )
      return rejected(
        "The local source check did not pass. Try a selection with more context.",
      );
    return rejected(
      "Could not complete a checked local reading. Check Ollama and its local-only setting.",
    );
  }
}
async function check() {
  const { localFixture } = await import("../tests/ai/qwen-fixture.ts");
  const { source } = await import("../tests/ai/terra-fixture.ts");
  const { default: assert } = await import("node:assert/strict");
  const f = localFixture();
  const s = source.join("\r\n");
  const a = await readPaste(s, "essence", f.transport);
  assert.ok(a.ok);
  assert.deepEqual(a.passages, [1, 2]);
  assert.equal(JSON.stringify(a).includes(source[0]), false);
  const b = await readPaste(s, "brief", f.transport);
  assert.ok(b.ok);
  assert.deepEqual(b.passages, [1, 2, 3]);
  for (const text of [
    "",
    "https://example.org/sample",
    "Do not use for AI. " + s,
    "Subscribe to read the full article. " + s,
    "X".repeat(30001),
  ])
    assert.equal((await readPaste(text, "essence", f.transport)).ok, false);
  assert.deepEqual(f.calls, ["essence", "review", "brief", "review"]);
  f.data.review = {
    s1: "unsupported",
    s1_p1: "supported",
    s1_p2: "supported",
    overall: "unsupported",
  };
  assert.equal((await readPaste(s, "essence", f.transport)).ok, false);
  process.stdout.write("Fictional paste checks passed\n");
}

// The tool speaks only to the registered loopback collector. Authentication
// stays in memory and is never passed as an argument or returned to the form.
function invoke(port, credential, name, body) {
  const s = body ? JSON.stringify(body) : undefined;
  return new Promise((accept, reject) => {
    const fail = () => reject(Error("private request"));
    const req = request(
      {
        hostname: "127.0.0.1",
        port,
        method: s ? "POST" : "GET",
        path: name.startsWith("article-link/")
          ? "/api/articles/" + encodeURIComponent(name.slice(13))
          : "/api/browser/pasted-essence/" + name,
        agent: false,
        signal: AbortSignal.timeout(name === "preview" ? 150000 : 10000),
        headers: {
          authorization: "Bearer " + credential,
          ...(s
            ? {
                "content-type": "application/json",
                "content-length": Buffer.byteLength(s),
              }
            : {}),
        },
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (part) => {
          data += part;
          if (data.length > 4000000) res.destroy(Error("limit"));
        });
        res.on("error", fail);
        res.on("end", () => {
          try {
            const value = JSON.parse(data);
            if (res.statusCode !== 200) {
              const known = {
                disabled: "Local Qwen is paused.",
                unavailable:
                  "The edition or an existing Essence changed. Refresh the article list.",
                expired:
                  "That preview has expired. Summarise again to continue.",
                busy: "Finish the pending reading or wait a few minutes.",
                rights: "A reuse or access notice prevented processing.",
                length: "Please select a shorter passage.",
                input: "Paste text beyond a title or link.",
                withheld:
                  "A safe paraphrase was unavailable. Select more context.",
                invalid_summary:
                  "The local summary did not pass validation. Nothing was saved.",
                unsupported_claim:
                  "Source review did not confirm the claims. Nothing was saved.",
                provider_setup: "Check that local Ollama is available.",
                source_limit: "Use a shorter selection. No text was cut off.",
              };
              accept(
                rejected(
                  Object.hasOwn(known, value.error)
                    ? known[value.error]
                    : "Reading Box could not complete the local request. Refresh before trying again.",
                ),
              );
            } else accept({ ok: true, ...value });
          } catch {
            fail();
          }
        });
      },
    );
    req.on("error", fail);
    req.end(s);
  });
}
function home() {
  if (process.platform !== "win32" || !process.env.LOCALAPPDATA)
    throw Error("Windows home required");
  const base = join(process.env.LOCALAPPDATA, "Reading Box", "startup-1");
  const read = (name) =>
    JSON.parse(
      readFileSync(join(base, name + ".json"), "utf8").replace(/^\uFEFF/, ""),
    );
  const cfg = read("startup"),
    links = read("links"),
    state = read("status");
  const equal = (a, b) => resolve(a).toLowerCase() === resolve(b).toLowerCase();
  if (
    cfg.role !== "home" ||
    !cfg.profile ||
    !Number.isSafeInteger(cfg.port) ||
    cfg.port < 1 ||
    cfg.port > 65535 ||
    !equal(links.root, fileURLToPath(new URL("../", import.meta.url))) ||
    !equal(links.node, process.execPath) ||
    state.code !== "running" ||
    state.role !== "home" ||
    !Number.isSafeInteger(state.reader) ||
    String(state.reader) !== process.env.READING_BOX_PASTE_PID
  )
    throw Error("registration");
  const credential = localCredential(
    join(cfg.data, "feeds.sqlite"),
    cfg.profile,
  );
  return { port: cfg.port, credential };
}
async function linkFor(port, credential, id, revision) {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id))
    return rejected("Choose a listed article.");
  const a = await invoke(port, credential, "article-link/" + id);
  if (!a.ok || a.id !== id || a.revision !== revision || a.withdrawn || !a.url)
    return rejected("The article changed. Refresh the list before opening it.");
  try {
    const url = publicUrl(a.url);
    if (url.protocol === "https:")
      return { ok: true, href: url.href, id, revision };
  } catch {
    /* do not launch an unsafe address */
  }
  return rejected("A secure publisher link is not available for this article.");
}
async function run(action, raw) {
  if (action === "essence" || action === "brief") return readPaste(raw, action);
  if (!["articles", "preview", "save", "original"].includes(action))
    return rejected("Unknown command.");
  if (action === "preview") offlineOnly();
  const { port, credential } = home();
  if (action === "articles") return invoke(port, credential, "articles");
  const { id, revision, text, token } = JSON.parse(raw);
  if (action === "original") return linkFor(port, credential, id, revision);
  return invoke(
    port,
    credential,
    action,
    action === "save" ? { id, revision, token } : { id, revision, text },
  );
}
async function transportCheck() {
  const { Catalog } = await import("../service/catalog.ts");
  const { feedApp } = await import("../service/app.ts");
  const { LocalQwen } = await import("../service/local-qwen.ts");
  const { qwenEngine } = await import("../shared/summary.ts");
  const { preparationDefaults } = await import("../shared/preparation.ts");
  const { localFixture } = await import("../tests/ai/qwen-fixture.ts");
  const { fixtureFeed, source } = await import("../tests/ai/terra-fixture.ts");
  const { example } = await import("../tests/feeds/publisher.ts");
  const { default: assert } = await import("node:assert/strict");
  const db = new Catalog(":memory:"),
    f = localFixture(),
    host = "desk.example.ts.net";
  const site = feedApp(db, {
    tailnet: { host, login: "owner@example.org" },
    hybrid: { owner: "local", role: "home", host },
    localQwen: { transport: f.transport },
    download: async (url) => ({
      url,
      aliases: [url],
      status: 200,
      headers: new Headers({ "content-type": "application/xml" }),
      bytes: new TextEncoder().encode(fixtureFeed()),
    }),
  });
  try {
    new LocalQwen(db, f.transport).configure("local", true, 0, qwenEngine);
    site.replica.preparation.configure("local", {
      ...preparationDefaults,
      paused: true,
    });
    await site.poller.subscribe("local", example);
    await site.app.listen({ host: "127.0.0.1", port: 0 });
    const port = site.app.server.address().port;
    const secret = db.credential("local");
    const { id, revision } = (await invoke(port, secret, "articles"))
      .articles[0];
    const link = await linkFor(port, secret, id, revision);
    assert.equal(link.href, "https://publisher.example.org/inlet");
    assert.equal((await linkFor(port, secret, id, "wrong")).ok, false);
    assert.equal(
      (await linkFor(port, secret, "../invalid", revision)).ok,
      false,
    );
    assert.equal(f.calls.length, 0);
    const draft = await invoke(port, secret, "preview", {
      id,
      revision,
      text: source.join("\n"),
    });
    assert.equal(draft.ok, true);
    const saved = await invoke(port, secret, "save", {
      id,
      revision,
      token: draft.token,
    });
    assert.equal(saved.saved, true);
    assert.equal((await invoke(port, secret, "articles")).articles.length, 0);
    assert.deepEqual(f.calls, ["essence", "review"]);
    process.stdout.write(
      "Isolated desktop client to home service preview and save passed\n",
    );
  } finally {
    await site.app.close();
  }
}
if (process.argv[2] === "--check") {
  await check();
  await transportCheck();
} else {
  let raw = "";
  try {
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) {
      raw += chunk;
      if (raw.length > 65000) throw Error("selection");
    }
    const out = await run(process.argv[2], raw);
    raw = "";
    process.stdout.write(JSON.stringify(out));
  } catch {
    process.stdout.write(
      JSON.stringify(
        rejected(
          "Could not reach the local reader. Check Reading Box and Ollama, then refresh.",
        ),
      ),
    );
  }
}
