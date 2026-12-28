// Use the real released files and a disposable paired service. No installation,
// GitHub token, personal library or model is needed for these upgrade checks.
import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { join, dirname } from "node:path";
import process from "node:process";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { Buffer } from "node:buffer";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { chromium, expect } from "@playwright/test";
import { installation, update } from "../../tools/reader-update.mjs";
import { readingPreview } from "../reading/fixture.ts";
import { pairPage } from "../owner/journey.ts";
import { openUpdatedInbox } from "../upgrade/journey.ts";
import { preparationDefaults } from "../../shared/preparation.ts";

const plan = readFileSync("tools/reader-update.json");
const data = JSON.parse(plan);
const pin = "fb422705e4d08b1fffa75a4a0127531cc292be2c2a0d4bc8ef89bbc175f22a6c";
const sha = (b) => createHash("sha256").update(b).digest("hex");
const git = (...args) =>
  execFileSync("git", args, { maxBuffer: 16 * 1024 ** 2 });
const options = (values) => {
  const plan = Buffer.from(JSON.stringify({ ...data, ...values }));
  return { plan, pin: sha(plan) };
};
const get = async (url) => {
  const prefix =
    "https://raw.githubusercontent.com/deensomally/reading-inbox/" +
    data.commit +
    "/";
  assert.ok(url.startsWith(prefix));
  const name = url.slice(prefix.length);
  assert.ok(Object.hasOwn(data.changes, name));
  return git("show", data.commit + ":" + name);
};

function releasedHost(root) {
  execFileSync("tar", ["-xf", "-", "-C", root], {
    input: git("archive", "--format=tar", data.base),
  });
  const cli =
    process.platform === "win32"
      ? join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js")
      : join(
          dirname(process.execPath),
          "../lib/node_modules/npm/bin/npm-cli.js",
        );
  // The current lockfile no longer caches all dependencies of the 1.0 host.
  // Prime only the disposable release from its own lockfile before the
  // offline install. Never run lifecycle scripts during cache preparation.
  if (process.env.GITHUB_ACTIONS === "true")
    execFileSync(
      process.execPath,
      [cli, "ci", "--prefer-offline", "--ignore-scripts", "--no-audit"],
      { cwd: root },
    );
  execFileSync(process.execPath, [cli, "ci", "--offline", "--no-audit"], {
    cwd: root,
  });
  execFileSync(process.execPath, ["node_modules/vite/bin/vite.js", "build"], {
    cwd: root,
  });
}

if (process.send && process.argv[2] === "interrupt") {
  await update({
    root: process.argv[3],
    port: Number(process.argv[4]),
    plan,
    pin,
    get,
    action: "apply",
    step(name) {
      if (name === "index.html") process.exit(73);
    },
  });
} else
  test("live reader update from the Windows 1.0 host", async (t) => {
    assert.equal(sha(plan), pin);
    const changed = git("diff", "--name-only", data.base, data.commit)
      .toString()
      .trim()
      .split("\n")
      .filter(
        (f) =>
          !f.startsWith("tests/") &&
          !f.startsWith("docs/") &&
          f !== "README.md",
      );
    assert.deepEqual(changed.sort(), Object.keys(data.changes).sort());
    const dir = realpathSync.native(
      mkdtempSync(join(tmpdir(), "Reader tests ")),
    );
    const root = join(dir, "Reader install");
    mkdirSync(root);
    t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
    releasedHost(root);
    const dist = join(root, "dist");
    const entry = join(dist, "index.html"),
      worker = join(dist, "sw.js");
    const before = [entry, worker].map((p) => sha(readFileSync(p)));
    const original = () =>
      assert.deepEqual(
        [entry, worker].map((p) => sha(readFileSync(p))),
        before,
      );
    const startup = join(dir, "Reading Box", "startup-1");
    mkdirSync(startup, { recursive: true });
    const links = join(startup, "links.json");
    writeFileSync(links, JSON.stringify({ node: process.execPath, root }));
    assert.equal(installation(dir), root);
    const linksHash = sha(readFileSync(links));
    let calls = 0;
    const site = await readingPreview(dist, "paged", async () => {
      calls++;
      throw Error("No model");
    });
    const backend = site.backend();
    backend.replica.preparation.configure("local", {
      ...preparationDefaults,
      paused: true,
    });
    const run = (action, extras = {}) =>
      update({ root, port: site.port, plan, pin, get, action, ...extras });
    const unchanged = async () => {
      original();
      assert.match(await run("status"), new RegExp(data.base));
    };
    let browser;
    try {
      await t.test(
        "trust only the two exact released service workers, including Windows ordering",
        async () => {
          const js = '{url:"assets/index-aae_flcx.js",revision:null}';
          const css = '{url:"assets/index-BbIuoFCT.css",revision:null}';
          const live = readFileSync(worker, "utf8");
          const other = live.includes(js + "," + css)
            ? live.replace(js + "," + css, css + "," + js)
            : live.replace(css + "," + js, js + "," + css);
          assert.notEqual(live, other);
          try {
            writeFileSync(worker, other);
            assert.match(await run("status"), new RegExp(data.base));
            writeFileSync(worker, other + " ");
            await assert.rejects(
              run("status"),
              /Unrecognised 1.0 service worker/,
            );
          } finally {
            writeFileSync(worker, live);
          }
          await unchanged();
        },
      );
      await t.test(
        "reject unapproved plans, sources, host drift and redirected folders",
        async () => {
          await unchanged();
          await assert.rejects(run("rollback"), /no earlier/);
          assert.throws(
            () =>
              execFileSync(
                process.execPath,
                ["tools/reader-update.mjs", "check", "0".repeat(64)],
                {
                  env: {
                    SystemRoot: process.env.SystemRoot,
                    LOCALAPPDATA: dir,
                  },
                  stdio: "pipe",
                },
              ),
            (err) =>
              err.status === 1 &&
              err.stderr.toString().includes("approved SHA-256"),
          );
          await assert.rejects(run("apply", { port: 0 }), /fetch failed/);
          await assert.rejects(
            run("apply", { pin: "0".repeat(64) }),
            /approved SHA/,
          );
          for (const name of [
            "../index.html",
            "service/app.ts",
            "src/new.css",
            "src/components/../App.tsx",
          ]) {
            await assert.rejects(
              run("apply", options({ changes: { [name]: pin } })),
              /presentation-only/,
            );
          }
          await assert.rejects(
            run("apply", options({ files: { ...data.files, "../x": pin } })),
            /reader script/,
          );
          await assert.rejects(
            run("apply", { get: async () => Buffer.from("unknown") }),
            /Unverified source/,
          );
          const path = join(root, "package-lock.json");
          const backup = readFileSync(path);
          writeFileSync(path, "{}");
          await assert.rejects(run("apply"), /supported 1.0/);
          writeFileSync(path, backup);
          const outside = join(dir, "other");
          linkSync(entry, outside);
          await assert.rejects(run("apply"), /file type/);
          rmSync(outside);
          const assets = join(dist, "assets");
          renameSync(assets, outside);
          symlinkSync(outside, assets, "junction");
          try {
            await assert.rejects(run("apply"), /local installation/);
          } finally {
            rmSync(assets);
            renameSync(outside, assets);
          }
          await unchanged();
        },
      );
      await t.test(
        "preflight verifies a clean rebuild and excludes a concurrent writer",
        async () => {
          let requests = 0;
          const result = await run("check", {
            get: async (url) => {
              if (!requests++)
                await assert.rejects(run("apply"), (err) => err.errcode === 5);
              return get(url);
            },
          });
          assert.match(result, /Compatible/);
          assert.equal(requests, Object.keys(data.changes).length);
          await unchanged();
          await assert.rejects(
            run("apply", options({ files: { ...data.files, "sw.js": pin } })),
            /Reader file mismatch: sw.js/,
          );
          await unchanged();
        },
      );
      await t.test("restore both entry files on a switch failure", async () => {
        await assert.rejects(
          run("apply", {
            step(name) {
              if (name === "sw.js") throw Error("fault");
            },
          }),
          /Restored and verified/,
        );
        await unchanged();
      });
      await t.test(
        "a process exit between page and worker recovers first, without downloading or advancing",
        async () => {
          const child = fork(
            import.meta.filename,
            ["interrupt", root, String(site.port)],
            { execArgv: [] },
          );
          assert.deepEqual(await once(child, "exit"), [73, null]);
          assert.equal(sha(readFileSync(entry)), data.files["index.html"]);
          assert.equal(sha(readFileSync(worker)), before[1]);
          await assert.rejects(run("status"), /Interrupted update/);
          assert.match(
            await run("apply", { get: assert.fail }),
            /Recovered the prior reader only/,
          );
          await unchanged();
        },
      );

      await t.test(
        "two paired profiles, offline activation, repeat apply and explicit rollback",
        async () => {
          browser = await chromium.launch({
            channel: process.platform === "win32" ? "msedge" : "chromium",
          });
          const phone = await browser.newPage({
            isMobile: true,
            hasTouch: true,
            viewport: { width: 412, height: 915 },
            colorScheme: "dark",
          });
          const desk = await browser.newPage();
          let batches = 0;
          const prepare = (p) =>
            p.getByRole("button", { name: "Prepare Essences", exact: true });
          const articles = (p) => p.locator(".inbox-essence");
          for (const p of [desk, phone]) {
            p.on("request", (r) => {
              if (
                r.method() === "POST" &&
                r.url().endsWith("/preparation/batch")
              )
                batches++;
            });
            await pairPage(p, site, "default");
            await expect(articles(p)).toHaveCount(40);
            await p.evaluate(async () => {
              globalThis.localStorage.setItem(
                "reading-box.load-more",
                "manual",
              );
              await globalThis.navigator.serviceWorker.ready;
            });
            await p.reload();
            await expect(articles(p)).toHaveCount(40);
            await expect(prepare(p)).toHaveCount(0);
          }
          await phone.context().setOffline(true);
          await phone.reload();
          await expect(articles(phone)).toHaveCount(40);
          assert.match(await run("apply"), /Updated and verified/);
          assert.match(
            await run("apply", { get: assert.fail }),
            /Already verified/,
          );
          assert.match(await run("status"), new RegExp(data.commit));
          await openUpdatedInbox(desk, site.url);
          await expect(prepare(desk)).toBeInViewport();
          await expect(prepare(phone)).toHaveCount(0);
          await phone.context().setOffline(false);
          const prompt = phone.getByRole("button", {
            name: "Update Reading Box",
          });
          await expect(prompt).toBeVisible({ timeout: 20000 });
          await prompt.tap();
          await expect(prepare(phone)).toBeInViewport();
          await expect(articles(phone)).toHaveCount(40);
          await expect(
            phone.getByRole("button", { name: "Show more articles" }),
          ).toHaveCount(1);
          await prepare(phone).tap();
          const chooser = phone.getByRole("dialog", {
            name: "Prepare Essences",
          });
          await expect(chooser.getByLabel("Batch size")).toHaveValue("5");
          await phone.getByRole("button", { name: "Close dialog" }).tap();
          await phone.context().setOffline(true);
          await phone.reload();
          await expect(prepare(phone)).toBeInViewport();
          await expect(articles(phone)).toHaveCount(40);
          assert.match(
            await run("rollback", { get: assert.fail }),
            /Rolled back and verified/,
          );
          await unchanged();
          await openUpdatedInbox(desk, site.url);
          await expect(articles(desk)).toHaveCount(40);
          await expect(prepare(desk)).toHaveCount(0);
          await assert.rejects(
            run("apply", options({ sequence: 1 })),
            /reuses its number/,
          );
          assert.equal(sha(readFileSync(links)), linksHash);
          assert.equal(backend, site.backend());
          assert.equal(batches, 0);
          assert.equal(calls, 0);
        },
      );
    } finally {
      await browser?.close();
      await site.close();
    }
  });
