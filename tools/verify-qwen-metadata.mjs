/* global process, URL */
// Node 24. Disposable loopback Ollama metadata fixture. Refuse to start
// if there is already a server on the test port. Run only in a test environment.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const run = promisify(execFile);
const file = fileURLToPath(
  new URL("./check-reading-box-qwen.mjs", import.meta.url),
);
const name = "hf.co/HauhauCS/Qwen3.5-4B-Uncensored-HauhauCS-Aggressive:Q4_K_M";
const digest =
  "4310275f6cc70ead50de05572c74f4fd0abff2037fa9aeabce0358f38853a659";
const tag = { name, digest };
const details = { quantization_level: "Q4_K_M" };
const info = {
  model_info: {
    "general.architecture": "qwen35",
    "qwen35.context_length": 32768,
  },
  details,
};
const paths = ["GET /api/tags", "POST /api/show", "GET /api/version"];
for (const [label, models, show, count, match] of [
  ["exact reviewed build", [tag], info, 3, /MATCH/],
  [
    "optional context missing",
    [tag],
    { model_info: { "general.architecture": "qwen35" } },
    3,
    /capacity was not reported/,
  ],
  ["alias only", [{ ...tag, name: "alias" }], info, 1, /different tag/],
  [
    "generic Qwen",
    [{ name: "qwen3.5:4b", digest: "other" }],
    info,
    1,
    /absent/,
  ],
  [
    "different digest",
    [{ ...tag, digest: "other" }],
    info,
    1,
    /digest differs/,
  ],
  ["remote tag", [{ ...tag, remote_host: "remote" }], info, 1, /remote/],
  [
    "remote show",
    [tag],
    { ...info, remote_model: "remote" },
    2,
    /Expected local/,
  ],
  [
    "wrong architecture",
    [tag],
    { model_info: { "general.architecture": "other" } },
    2,
    /Expected local/,
  ],
  [
    "wrong quantization",
    [tag],
    { ...info, details: { quantization_level: "Q2" } },
    2,
    /Quantization/,
  ],
  [
    "small context",
    [tag],
    { model_info: { ...info.model_info, "qwen35.context_length": 4096 } },
    2,
    /context/,
  ],
  ["redirect rejected", null, null, 1, /Cannot verify/],
  ["malformed inventory", "invalid", null, 1, /Unrecognised/],
]) {
  test(label, async (t) => {
    const seen = [];
    const server = createServer(async (req, res) => {
      seen.push(req.method + " " + req.url);
      let body = "";
      for await (const b of req) body += b;
      if (req.url === "/api/show")
        assert.deepEqual(JSON.parse(body), { model: name });
      else assert.equal(body, "");
      assert.equal(req.headers.authorization, undefined);
      if (models === null) {
        res.writeHead(302, { location: "/bad" });
        res.end();
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify(
          req.url === "/api/tags"
            ? { models }
            : req.url === "/api/show"
              ? show
              : { version: "0.40.21" },
        ),
      );
    });
    server.listen(11434, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const r = await run(process.execPath, [file]).catch((e) => e);
    assert.deepEqual(seen, paths.slice(0, count));
    assert.equal(r.code ?? 0, count === 3 ? 0 : 1);
    assert.match(r.stdout + r.stderr, match);
  });
}
