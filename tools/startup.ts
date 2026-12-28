// Per-user Windows supervisor. No listener, credentials, HTTP controls or
// global network configuration. Start the prebuilt reader through Node IPC.
import { fork, execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { createConnection } from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { acquireInstance } from "../service/instance.ts";
import { localRoot, localTransport } from "../service/ollama.ts";
import {
  checkIdentity,
  readerEnvironment,
  privateRoute,
  readerTarget,
  Recovery,
  type Startup,
} from "./startup-policy.ts";

const execute = promisify(execFile);
const root = fileURLToPath(new URL("../", import.meta.url));
const alive = (child?: ChildProcess) =>
  !!child &&
  child.exitCode === null &&
  child.signalCode === null &&
  !!child.pid;
const options = { windowsHide: true, timeout: 5000, encoding: "utf8" as const };

// Older collectors predate the file lock. Refuse an occupied origin or
// service port before starting any reader or opening the writable library.
function portFree(port: number) {
  return new Promise<boolean>((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    const done = (free: boolean) => {
      socket.destroy();
      resolve(free);
    };
    socket.once("connect", () => done(false));
    socket.once("error", (err: NodeJS.ErrnoException) =>
      done(err.code === "ECONNREFUSED"),
    );
    socket.setTimeout(2000, () => done(false));
  });
}
async function portsFree(c: Startup) {
  return (await portFree(c.port)) && (await portFree(5173));
}
async function route(c: Startup) {
  if (c.role === "laptop") return "local";
  try {
    const info = JSON.parse(
      (await execute(c.tailscale!, ["status", "--json"], options)).stdout,
    );
    if (info.BackendState !== "Running") return "waiting";
    if (info.Self?.DNSName?.toLowerCase().replace(/\.$/, "") !== c.host)
      return "conflict";
    const current = JSON.parse(
      (await execute(c.tailscale!, ["serve", "status", "--json"], options))
        .stdout,
    );
    return privateRoute(c.host, current);
  } catch {
    return "waiting";
  }
}
async function ollama() {
  try {
    const reply = await localTransport(localRoot + "/api/tags", {
      signal: AbortSignal.timeout(1800),
    });
    return reply.ok;
  } catch {
    return false;
  }
}

// Only the supervised Windows reader can send this fixed message. Never
// resolve an executable through PATH, download a model or change a login item.
function startOllama(env: NodeJS.ProcessEnv) {
  const local = process.env.LOCALAPPDATA;
  if (process.platform !== "win32" || !local || !isAbsolute(local)) return;
  const cwd = join(local, "Programs", "Ollama");
  const exe = join(cwd, "ollama.exe");
  if (!existsSync(exe)) return;
  const server = spawn(exe, ["serve"], {
    cwd,
    windowsHide: true,
    stdio: "ignore",
    env: { ...env, OLLAMA_HOST: "127.0.0.1:11434", OLLAMA_NO_CLOUD: "1" },
  });
  server.on("error", () => {});
  return server;
}

async function stopChild(child?: ChildProcess, reader = false) {
  if (!child || !alive(child)) return;
  // Disconnect is observable even if the child is still importing the
  // reader and has not yet registered its shutdown handler.
  if (!reader) child.kill();
  else if (child.connected) child.disconnect();
  const deadline = Date.now() + 30000;
  while (alive(child) && Date.now() < deadline) await wait(100);
  if (alive(child)) {
    child.kill();
    // Do not announce a maintenance stop while the data owner is exiting.
    while (alive(child)) await wait(100);
  }
}

// No automatic recovery of a maintenance pause or a circuit-breaker stop.
// No code path signals a PID from disk or changes an existing Serve route.
async function run(directory: string, c: Startup & { identity?: string }) {
  const file = (name: string) => join(directory, name);
  const release = acquireInstance(file("supervisor.lock.sqlite"));
  if (!release) return;
  let quitting = false;
  const stop = () =>
    quitting ||
    ["paused", "stopped", "faulted"].some((name) => existsSync(file(name)));
  const halt = () => {
    quitting = true;
  };
  process.once("SIGTERM", halt);
  process.once("SIGINT", halt);
  let reader: ChildProcess | undefined, serve: ChildProcess | undefined;
  let ownedOllama: ChildProcess | undefined;
  let connection = "local",
    model = false;
  let state = "";
  function record(code: string) {
    const next = JSON.stringify({
      code,
      connection,
      model,
      reader: alive(reader) ? reader!.pid : null,
      supervisor: process.pid,
      role: c.role,
    });
    if (state === next) return;
    writeFileSync(file("next.json"), next);
    renameSync(file("next.json"), file("status.json"));
    state = next;
  }
  function fault(code: string) {
    writeFileSync(file("faulted"), code);
    record(code);
  }
  const pause = async (ms: number) => {
    const until = Date.now() + ms;
    while (Date.now() < until && !stop())
      await wait(Math.min(500, Math.max(1, until - Date.now())));
  };
  const backoff = new Recovery();
  try {
    if (stop()) return;
    const env = readerEnvironment(c);
    if (
      checkIdentity(c) !== c.identity ||
      !existsSync(join(root, "dist", "index.html"))
    )
      return fault("check-installation");
    record("starting");
    while (!stop()) {
      if (checkIdentity(c) !== c.identity) return fault("check-installation");
      if (!(await portsFree(c))) return fault("check-existing-service");
      // Check for a conflicting existing route before binding. Reconnect in
      // the background if Tailscale has not finished signing in yet.
      connection = await route(c);
      if (connection === "conflict") return fault("check-private-route");
      if (stop()) break;
      record("starting");
      let readyAt = 0;
      reader = fork(
        join(root, "service", "main.ts"),
        ["--reader", "--local-qwen", "--supervised"],
        {
          cwd: root,
          env,
          execArgv: ["--experimental-strip-types", "--experimental-sqlite"],
          windowsHide: true,
          stdio: ["ignore", "ignore", "ignore", "ipc"],
        },
      );
      const child = reader;
      child.on("error", () => {});
      child.on("message", (m) => {
        if (m === "locked" && child.connected && !stop())
          child.send("start", () => {});
        if (m === "ready") readyAt = Date.now();
        if (
          m === "ollama" &&
          readyAt &&
          child === reader &&
          alive(child) &&
          !stop() &&
          !alive(ownedOllama)
        ) {
          // Optional. The caller still has its normal deadline and pin checks.
          try {
            ownedOllama = startOllama(env);
          } catch {
            // A missing local server must not stop reading.
          }
        }
      });
      const started = Date.now();
      let inspectAt = 0,
        serveStarted = 0;
      const serveRetries = new Recovery();
      while (alive(reader) && !stop()) {
        if (!readyAt && Date.now() - started > 90000) break;
        if (readyAt && Date.now() >= inspectAt) {
          // The child has bound both loopback sockets. The browser may open
          // even if a model probe or the next network check is slow.
          record("running");
          [connection, model] = await Promise.all([route(c), ollama()]);
          if (!alive(reader) || stop()) break;
          if (connection === "conflict") {
            fault("check-private-route");
            break;
          }
          const reconnecting =
            connection === "waiting" && Date.now() - readyAt < 45000;
          inspectAt = Date.now() + (reconnecting ? 2000 : 30000);
          if (serve && alive(serve) && connection === "free") {
            if (Date.now() - serveStarted >= 30000) await stopChild(serve);
            else {
              connection = "starting";
              inspectAt = Date.now() + 2000;
            }
          }
          if (serve && !alive(serve)) {
            const delay = serveRetries.delay(Date.now() - serveStarted);
            if (delay === undefined) {
              fault("check-private-serve");
              break;
            }
            serve = undefined;
            inspectAt = Date.now() + delay;
            connection = "retrying";
          } else if (connection === "free" && !serve) {
            // Foreground mode owns only this temporary session. A pre-existing
            // exact persistent mapping is reused, never stopped or rewritten.
            serve = spawn(
              c.tailscale!,
              ["serve", "--https=443", readerTarget],
              { windowsHide: true, stdio: "ignore", env },
            );
            serve.on("error", () => {});
            serveStarted = Date.now();
            inspectAt = Date.now() + 2000;
            connection = "starting";
          }
          record("running");
        }
        await pause(500);
      }
      await stopChild(serve);
      serve = undefined;
      const deliberate = reader.exitCode === 0;
      await stopChild(reader, true);
      reader = undefined;
      if (stop()) break;
      if (deliberate) {
        writeFileSync(file("stopped"), "");
        break;
      }
      const delay = backoff.delay(readyAt ? Date.now() - readyAt : 0);
      if (delay === undefined) return fault("recovery-stopped");
      record("backoff");
      await pause(delay);
    }
  } catch {
    fault("check-installation");
  } finally {
    await stopChild(serve);
    await stopChild(reader, true);
    await stopChild(ownedOllama);
    record(
      existsSync(file("faulted"))
        ? readFileSync(file("faulted"), "utf8")
        : "stopped",
    );
    release();
  }
}

async function main() {
  const [action, path] = process.argv.slice(2);
  if (!path || process.versions.node.split(".")[0] !== "24") throw Error();
  const dir = resolve(path);
  const config = join(dir, "startup.json");
  const settings = JSON.parse(
    readFileSync(config, "utf8").replace(/^\uFEFF/, ""),
  );
  if (action === "idle") {
    const release = acquireInstance(join(dir, "supervisor.lock.sqlite"));
    if (!release) {
      process.exitCode = 3;
      return;
    }
    try {
      // The reader may still be draining after a supervisor crash, or it
      // may have been started manually. Never signal it or assume it is idle.
      const lock = join(settings.data, "collector.lock.sqlite");
      if (existsSync(lock)) {
        const releaseReader = acquireInstance(lock);
        if (releaseReader) releaseReader();
        else process.exitCode = 4;
      }
    } finally {
      release();
    }
    return;
  }
  if (action === "install") {
    readerEnvironment(settings);
    const identity = checkIdentity(settings);
    if (!existsSync(join(root, "dist", "index.html"))) throw Error();
    if (!(await portsFree(settings))) throw Error();
    if (
      settings.role === "home" &&
      !["free", "existing"].includes(await route(settings))
    )
      throw Error();
    writeFileSync(config, JSON.stringify({ ...settings, identity }));
  } else if (action === "run") await run(dir, settings);
  else throw Error();
}

main().catch(() => {
  console.error(
    "Reading Box startup check failed. Verify Node 24, the production build, role, paused paid mode, database, free local ports and private Serve configuration.",
  );
  process.exitCode = 1;
});
