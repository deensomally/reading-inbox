/* global Buffer, console, AbortSignal, process */
// Save this file locally. From PowerShell on each PC run
// node .\check-reading-box-qwen.mjs
// Reading Box PR #17, fd323d4db16ede06e7e2d182fb533bf1a8b9a6af
// Node 24, no dependencies. This checks Ollama metadata only. No inference,
// model downloads, Reading Box database access, file writes or remote endpoints.
import { request } from "node:http";

const requiredName =
  "hf.co/HauhauCS/Qwen3.5-4B-Uncensored-HauhauCS-Aggressive:Q4_K_M";
const requiredDigest =
  "4310275f6cc70ead50de05572c74f4fd0abff2037fa9aeabce0358f38853a659";
const requiredContext = 16384;
const remote = (value) => !!(value?.remote_model || value?.remote_host);
const mismatch = (message) => {
  throw new Error(message);
};

function metadata(path) {
  if (!["/api/version", "/api/tags", "/api/show"].includes(path)) throw Error();
  const body =
    path === "/api/show" ? JSON.stringify({ model: requiredName }) : undefined;
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: "127.0.0.1",
        port: 11434,
        agent: false,
        method: body ? "POST" : "GET",
        path,
        headers: body ? { "content-type": "application/json" } : {},
        signal: AbortSignal.timeout(6000),
      },
      (res) => {
        res.on("error", reject);
        if (res.statusCode !== 200) {
          res.destroy();
          reject(Error());
          return;
        }
        const chunks = [];
        let total = 0;
        res.on("data", (chunk) => {
          total += chunk.length;
          if (total > 2 * 1024 * 1024) {
            res.destroy();
            reject(Error());
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch {
            reject(Error());
          }
        });
      },
    );
    req.on("error", reject);
    req.end(body);
  }).catch(() =>
    mismatch(
      "Cannot verify " +
        path +
        " on local Ollama at 127.0.0.1:11434. Check that Ollama is running locally.",
    ),
  );
}

async function check() {
  const tags = await metadata("/api/tags");
  if (!Array.isArray(tags?.models)) mismatch("Unrecognised model inventory.");
  const exact = tags.models.filter((m) => m?.name === requiredName);
  if (!exact.length) {
    if (tags.models.some((m) => m?.digest === requiredDigest && !remote(m)))
      mismatch(
        "The reviewed digest exists under a different tag. The current reader requires the exact tag. Review the alias locally before changing anything.",
      );
    mismatch(
      "The exact Reading Box model tag is absent. A model labelled Qwen 3.5 4B may be a different build.",
    );
  }
  if (exact.length !== 1 || remote(exact[0]))
    mismatch("Model tag is ambiguous or remote.");
  if (exact[0].digest !== requiredDigest)
    mismatch(
      "The tag exists but its manifest digest differs from the reviewed release.",
    );
  const info = await metadata("/api/show");
  if (remote(info) || info?.model_info?.["general.architecture"] !== "qwen35")
    mismatch("Expected local qwen35 model metadata.");
  for (const details of [info.details, exact[0].details]) {
    if (
      details?.quantization_level != null &&
      details.quantization_level !== "Q4_K_M"
    )
      mismatch(
        "Quantization metadata conflicts with the reviewed Q4_K_M build.",
      );
  }
  const size = info.model_info["qwen35.context_length"];
  if (size != null && (!Number.isSafeInteger(size) || size < requiredContext))
    mismatch("The reported context does not support 16,384 tokens.");
  let version;
  try {
    version = (await metadata("/api/version"))?.version;
  } catch {
    /* Not part of the reader's identity check. */
  }
  console.log(
    "MATCH  Reviewed local tag, full manifest digest and qwen35 architecture.",
  );
  console.log(
    size == null
      ? "Context capacity was not reported. Verify 16,384 tokens during local acceptance."
      : "Reported model context supports at least 16,384 tokens.",
  );
  console.log(
    "Ollama version",
    typeof version === "string" &&
      /^\d+\.\d+\.\d+([-+.][a-zA-Z0-9.-]+)?$/.test(version)
      ? version
      : "unreported",
    "(reference 0.40.21).",
  );
  console.log(
    "Metadata check only. Runtime capacity, network exposure, cloud settings and inference speed require separate checks.",
  );
}
try {
  await check();
} catch (error) {
  console.error("STOP ", error.message || "Unrecognised metadata.");
  console.error(
    "Leave the installed model unchanged. No download or fallback was attempted.",
  );
  process.exitCode = 1;
}
