// A single portable, offline file. Never bundle a live database, session,
// service credentials, service worker or network client into the preview.
import { build } from "vite";
import { writeFile, mkdir } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { createHash } from "node:crypto";
import process from "node:process";
import console from "node:console";
const file = resolve(
  process.argv[2] ?? "playwright-report/Reading-Box-1.0.html",
);
const result = await build({
  configFile: false,
  publicDir: false,
  build: {
    write: false,
    cssCodeSplit: false,
    assetsInlineLimit: 1e7,
    target: "es2022",
    rollupOptions: {
      input: "tests/reading/sampler.tsx",
      output: { inlineDynamicImports: true },
    },
  },
  define: { __DEMO_ESSENCES__: "{}" },
});
const js = result.output
  .find((entry) => entry.type === "chunk")
  .code.replace(/<\/script/gi, "<\\/script");
const styles = result.output.find((entry) =>
  entry.fileName.endsWith(".css"),
).source;
const digest = createHash("sha256").update(js).digest("base64");
const html = `<!doctype html><html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:; script-src 'sha256-${digest}'; base-uri 'none'; form-action 'none'">
<title>Reading Box 1.0 · Offline preview</title><style>${styles}</style></head>
<body><main id="root"></main><script type="module">${js}</script></body></html>`;
await mkdir(dirname(file), { recursive: true });
await writeFile(file, html, { flag: "wx" });
console.log("Saved the offline preview to " + file);
