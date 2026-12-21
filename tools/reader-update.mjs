// Standalone, owner-invoked reader update. Only Node built-ins and the
// existing installation's Vite are used. Do not import code from a download.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import process from "node:process";
import { Buffer } from "node:buffer";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";

const base = {
  sequence: 0,
  commit: "978704a4406d98a3e9a6029430ab0d42287dc74e",
  files: {
    "assets/index-BbIuoFCT.css":
      "2dbc212959536acef5eb9a2eeeaa3eedab92eab1fd02f2979212fdbf1760038b",
    "assets/index-aae_flcx.js":
      "a34dfe4c6f3c301fd150470468de4b7d9e003daef47556b2d158c92667ce668a",
    "index.html":
      "318bc5e6d435f3f1f1a299bc25670ed90c47795934059ec91c06a91a066d2825",
    "sw.js": "d105133bafb7c44be2972f5fd9d5d0e1c0b3535f6dadc133db1b976fdc042765",
  },
};
const hostHash =
  "3cbb55e1833c6a9aaebcdb0cd763ce9f08aaebc726f4eb3394fcaed6e66c5824";
const commonHash =
  "6f23d8ca201ef73143071169303e94221661294cc75082a5737daf8075b21e6c";
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const digest = /^[0-9a-f]{64}$/;
const asset = /^assets\/index-[\w-]{8}\.(js|css)$/;
const entries = ["index.html", "sw.js"];

class UpdateError extends Error {}
function check(ok, message) {
  if (!ok) throw new UpdateError(message);
}
function directory(path) {
  check(
    lstatSync(path).isDirectory() &&
      realpathSync.native(resolve(path)) === resolve(path),
    "Use an ordinary local installation without redirected folders.",
  );
}
function bytes(path) {
  const stat = lstatSync(path);
  check(
    stat.isFile() && stat.nlink === 1 && stat.size < 8 * 1024 * 1024,
    "Unexpected file type, link or size. Leave the installation in place.",
  );
  return readFileSync(path);
}
function list(root, prefix = "") {
  const dir = join(root, prefix);
  directory(dir);
  return readdirSync(dir, { withFileTypes: true }).flatMap((item) => {
    check(
      item.isFile() || item.isDirectory(),
      "Use an ordinary local installation without redirected folders.",
    );
    const name = prefix + item.name;
    return item.isDirectory() ? list(root, name + "/") : [name];
  });
}
function fingerprint(root, names) {
  return sha(
    names
      .sort()
      .map((name) => sha(bytes(join(root, name))) + "  " + name + "\n")
      .join(""),
  );
}
function hostInputs(root) {
  directory(root);
  const inputs = [
    "index.html",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "vite.config.ts",
    ...["api/", "src/", "public/", "shared/"].flatMap((dir) => list(root, dir)),
  ];
  const host = [
    ...inputs,
    ...list(root, "service/"),
    "tools/startup.ts",
    "tools/startup-policy.ts",
    "tools/ReadingBox-Startup.ps1",
  ];
  directory(join(root, "tools"));
  check(
    fingerprint(root, host) === hostHash,
    "This installation does not match the supported 1.0 host.",
  );
  return inputs;
}
// Workbox ordered a mixed-case pair of URLs differently on NTFS in 1.0.
// Pin both complete byte sequences. Never normalise the worker on rollback.
function installedBase(dist) {
  directory(dist);
  const worker = sha(bytes(join(dist, "sw.js")));
  check(
    worker === base.files["sw.js"] ||
      worker ===
        "860fa1a652bdb546d6536541d9360f52eeb4a52cc78f8e2e80962af9c552cfb8",
    "Unrecognised 1.0 service worker.",
  );
  return { ...base, files: { ...base.files, "sw.js": worker } };
}

function checkOutput(files) {
  const names = Object.keys(files);
  check(
    names.length === 4 &&
      entries.every((n) => names.includes(n)) &&
      ["js", "css"].every((ext) =>
        names.some((n) => asset.test(n) && n.endsWith("." + ext)),
      ) &&
      Object.values(files).every((hash) => digest.test(hash)),
    "Expected just one reader script, stylesheet, page and worker.",
  );
}
function approved(plan, pin, inputs) {
  check(
    digest.test(pin) && sha(plan) === pin,
    "The plan does not match the approved SHA-256.",
  );
  const data = JSON.parse(plan);
  check(
    data.format === 1 &&
      data.base === base.commit &&
      typeof data.commit === "string" &&
      /^[a-f0-9]{40}$/.test(data.commit) &&
      Number.isSafeInteger(data.sequence) &&
      data.sequence > 0 &&
      data.commit !== base.commit,
    "Unsupported reader update plan.",
  );
  const changes = Object.entries(data.changes);
  check(
    changes.length > 0 &&
      changes.every(
        ([name, hash]) =>
          /^(src\/components\/[\w-]+\.tsx|src\/[\w-]+\.css)$/.test(name) &&
          inputs.includes(name) &&
          digest.test(hash),
      ),
    "This plan exceeds the presentation-only scope.",
  );
  checkOutput(data.files);
  return {
    sequence: data.sequence,
    commit: data.commit,
    files: data.files,
    changes: data.changes,
    pin,
  };
}

// Previous fingerprinted bundles stay available for older tabs. All common
// runtime, launch, font, manifest, demo and Workbox files must stay unchanged.
function common(dist) {
  const names = list(dist);
  check(
    fingerprint(
      dist,
      names.filter((n) => !entries.includes(n) && !asset.test(n)),
    ) === commonHash,
    "Unexpected shared reader files. A full compatibility review is needed.",
  );
}
function verify(dist, release) {
  checkOutput(release.files);
  common(dist);
  for (const [name, hash] of Object.entries(release.files))
    check(
      sha(bytes(join(dist, name))) === hash,
      "Reader file mismatch: " + name,
    );
}

async function download(url) {
  const res = await globalThis.fetch(url, {
    // Builds can exceed the lifetime of a pooled loopback connection.
    headers: { connection: "close" },
    redirect: "error",
    cache: "no-store",
    credentials: "omit",
    signal: globalThis.AbortSignal.timeout(15000),
  });
  check(res.status === 200, "The approved file is unavailable.");
  const parts = [];
  let size = 0;
  for await (const part of res.body) {
    size += part.length;
    check(size <= 2 * 1024 * 1024, "Reader download exceeded the limit.");
    parts.push(part);
  }
  return Buffer.concat(parts);
}
async function served(release, port) {
  for (const [name, hash] of Object.entries(release.files)) {
    const data = await download("http://127.0.0.1:" + port + "/" + name);
    check(
      sha(data) === hash,
      "The running reader does not match the verified files.",
    );
  }
}

async function build(root, temp, inputs, target, get) {
  const source = join(temp, "source");
  for (const name of inputs) {
    const file = join(source, name);
    mkdirSync(dirname(file), { recursive: true });
    const hash = target.changes[name];
    const data = hash
      ? await get(
          "https://raw.githubusercontent.com/deensomally/reading-inbox/" +
            target.commit +
            "/" +
            name,
        )
      : bytes(join(root, name));
    if (hash) check(sha(data) === hash, "Unverified source: " + name);
    writeFileSync(file, data, { flag: "wx" });
  }
  const vite = join(root, "node_modules", "vite", "bin", "vite.js");
  directory(dirname(vite));
  check(
    sha(bytes(vite)) ===
      "fa03478846d229651a3c6aa64833ba2c6cbf580a798b92bd8f47c7480bafb5d8",
    "The installed build tool does not match this host.",
  );
  // No npm, package scripts, .env files, inherited Node hooks or service keys.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR|PATH|PATHEXT|COMSPEC|HOME|USERPROFILE)$/i.test(
        k,
      ),
    ),
  );
  execFileSync(process.execPath, [vite, "build"], {
    cwd: source,
    env,
    stdio: "pipe",
    timeout: 120000,
    windowsHide: true,
  });
  const dist = join(source, "dist");
  verify(dist, target);
  return dist;
}

// Use one crash-released lock and a tiny recovery record in the installation,
// never in the library or the served directory. Do not rely on PID files.
function journal(db, dist) {
  db.exec(`
    PRAGMA trusted_schema = OFF;
    PRAGMA locking_mode = EXCLUSIVE;
    PRAGMA synchronous = FULL;
    BEGIN EXCLUSIVE;
    CREATE TABLE IF NOT EXISTS reader (id INTEGER PRIMARY KEY, data TEXT, hash TEXT);
    COMMIT;
  `);
  const row = db.prepare("SELECT * FROM reader WHERE id=1").get();
  if (row) check(sha(row.data) === row.hash, "The update record is damaged.");
  return {
    state: row
      ? JSON.parse(row.data)
      : { current: installedBase(dist), highest: 0 },
    save(state) {
      const data = JSON.stringify(state);
      db.prepare("INSERT OR REPLACE INTO reader VALUES(1,?,?)").run(
        data,
        sha(data),
      );
    },
  };
}
function snapshot(dist, edition) {
  verify(dist, edition);
  return {
    ...edition,
    backup: Object.fromEntries(
      entries.map((name) => [name, bytes(join(dist, name)).toString("base64")]),
    ),
  };
}

function replace(temp, dist, name, content, hash) {
  const path = join(temp, randomUUID());
  writeFileSync(path, content, { flag: "wx", flush: true });
  check(sha(bytes(path)) === hash, "Staged reader verification failed.");
  renameSync(path, join(dist, name));
}

// Never remove old bundles. Publish the page only when both referenced
// assets exist. The new worker is the final browser update signal.
function publish(temp, dist, from, to, step) {
  checkOutput(from.files);
  checkOutput(to.files);
  common(dist);
  for (const [name, hash] of Object.entries(to.files)) {
    const actual = sha(bytes(join(dist, name)));
    if (!entries.includes(name))
      check(actual === hash, "Missing or unexpected reader asset.");
    else {
      check(
        [hash, from.files[name]].includes(actual),
        "Unexpected reader entry. Check local security alerts.",
      );
      check(
        sha(Buffer.from(to.backup[name], "base64")) === hash,
        "Invalid reader backup.",
      );
    }
  }
  for (const name of entries) {
    if (sha(bytes(join(dist, name))) === to.files[name]) continue;
    replace(
      temp,
      dist,
      name,
      Buffer.from(to.backup[name], "base64"),
      to.files[name],
    );
    step?.(name);
  }
}

export async function update({
  root,
  action,
  plan,
  pin,
  port = 5173,
  get = download,
  step,
}) {
  check(
    ["apply", "check", "rollback", "status"].includes(action),
    "Unknown update action.",
  );
  const inputs = hostInputs(root);
  const dist = join(root, "dist");
  const work = join(root, ".reader-updates");
  if (!existsSync(work)) mkdirSync(work, { mode: 0o700 });
  directory(work);
  const path = join(work, "history.sqlite");
  for (const file of readdirSync(work)) {
    if (file.toLowerCase().startsWith("history.sqlite")) {
      const stat = lstatSync(join(work, file));
      check(
        stat.isFile() && stat.nlink === 1,
        "Unexpected update history path.",
      );
    }
  }
  const db = new DatabaseSync(path);
  let temp;
  try {
    const { state, save } = journal(db, dist);
    const current = state.current;
    async function validate(edition) {
      verify(dist, edition);
      await served(edition, port);
    }
    const prepare = action === "check" || action === "apply";
    const target = prepare ? approved(plan, pin, inputs) : state.previous;
    if (state.pending) {
      check(
        action === "rollback" || action === "apply",
        "Interrupted update. Use rollback to recover the last verified reader.",
      );
      temp = mkdtempSync(join(work, "recover-"));
      publish(temp, dist, state.pending, current);
      await validate(current);
      save({ ...state, pending: undefined });
      return (
        "Recovered the prior reader only. Verify it before trying again. " +
        current.commit
      );
    }
    await validate(current);
    if (action === "status") return "Verified running reader " + current.commit;
    check(target, "There is no earlier reader to restore.");
    if (prepare) {
      check(
        target.sequence > state.highest ||
          (target.sequence === state.highest && pin === state.pin),
        "This plan is older than the approved update or reuses its number.",
      );
      if (current.pin === pin)
        return "Already verified and current. " + current.commit;
    }
    temp = mkdtempSync(join(work, "stage-"));
    const built = prepare ? await build(root, temp, inputs, target, get) : dist;
    if (prepare) hostInputs(root); // The installation may have changed during the build.
    if (action === "check")
      return "Compatible. Verified the staged reader. " + target.commit;
    // Keep the worker live throughout. An interruption before this point can
    // leave at most unreferenced fingerprinted files.
    const next = prepare ? snapshot(built, target) : target;
    const previous = snapshot(dist, current);
    for (const [name, hash] of Object.entries(next.files)) {
      if (!asset.test(name)) continue;
      const file = join(dist, name);
      if (prepare && !existsSync(file))
        replace(temp, dist, name, bytes(join(built, name)), hash);
      check(
        sha(bytes(file)) === hash,
        "Conflicting reader asset. Check the installation.",
      );
    }
    await validate(current);
    const prior = { ...state, current: previous };
    save({ ...prior, pending: next });
    try {
      publish(temp, dist, current, next, step);
      await validate(next);
      save(
        prepare
          ? { current: next, previous, highest: target.sequence, pin }
          : { ...state, current: next, previous: undefined },
      );
    } catch {
      publish(temp, dist, next, previous);
      await validate(previous);
      save(prior);
      throw new UpdateError(
        "Update failed. Restored and verified the prior reader.",
      );
    }
    return (
      (prepare ? "Updated and verified. " : "Rolled back and verified. ") +
      next.commit
    );
  } finally {
    db.close();
    if (temp) {
      try {
        rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        process.stderr.write(
          "A private staging folder remains. Check local security alerts.\n",
        );
      }
    }
  }
}

const self = fileURLToPath(import.meta.url);

function localPath(path) {
  return (
    typeof path === "string" && isAbsolute(path) && !/^[/\\]{2}/.test(path)
  );
}
export function installation(local) {
  check(
    localPath(local),
    "Cannot locate this account's Reading Box startup settings.",
  );
  const startup = join(local, "Reading Box", "startup-1");
  directory(startup);
  const { node, root } = JSON.parse(bytes(join(startup, "links.json")));
  check(
    localPath(root) &&
      localPath(node) &&
      realpathSync.native(node) === realpathSync.native(process.execPath),
    "Use the existing local application and its registered Node installation.",
  );
  return root;
}

if (
  import.meta.main ??
  (process.argv[1] &&
    existsSync(process.argv[1]) &&
    realpathSync.native(process.argv[1]) === self)
) {
  const args = process.argv.slice(2);
  const wait = args.at(-1) === "--wait";
  if (wait) args.pop();
  try {
    check(
      process.versions.node.split(".")[0] === "24" &&
        !process.env.NODE_OPTIONS &&
        !process.env.NODE_PATH &&
        process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "0",
      "Use the registered Node 24 without environment overrides.",
    );
    const [action, pin] = args;
    const needsPlan = action === "apply" || action === "check";
    check(
      args.length === (needsPlan ? 2 : 1),
      "Use status, rollback, check <approved SHA-256> or apply <approved SHA-256>.",
    );
    const root = installation(process.env.LOCALAPPDATA);
    const plan = needsPlan
      ? bytes(join(dirname(self), "reader-update.json"))
      : undefined;
    process.stdout.write("Checking Reading Box. Leave the service running.\n");
    const result = await update({ root, action, plan, pin });
    process.stdout.write(result + "\n");
  } catch (error) {
    const message =
      error instanceof UpdateError
        ? error.message
        : error.code === "ERR_SQLITE_ERROR" && error.errcode === 5
          ? "Another update is in progress."
          : "Could not verify or switch the reader. Check the service, connection and security alerts. Use status before retrying.";
    process.stderr.write("Stopped. " + message + "\n");
    process.exitCode = 1;
  }
  if (wait && process.stdin.isTTY) {
    const input = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    try {
      await input.question("Press Enter to close. ");
    } finally {
      input.close();
    }
  }
}
