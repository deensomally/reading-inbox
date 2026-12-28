// Disposable Linux process test. Windows tests use an isolated Startup folder.
import { strict as assert } from "node:assert";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { execFileSync, fork, spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

test(
  "one real collector, private Serve only after readiness, bounded crash recovery, no inference and durable stops",
  { timeout: 90000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "reading sign in "));
    const file = (name: string) => join(dir, name);
    const flag = (name: string) => writeFileSync(file(name), "");
    const data = file("private");
    const tail = file("mock-serve");
    const requests: string[] = [];
    const tags = createServer((req, res) => {
      requests.push(req.method + " " + req.url);
      res.end('{"models":[]}');
    });
    const children = new Set<ReturnType<typeof spawn>>();
    t.after(async () => {
      flag("paused");
      for (const child of children)
        if (child.exitCode === null && !child.signalCode)
          await once(child, "exit");
      tags.close();
      rmSync(dir, { force: true, recursive: true });
    });
    // A real Ollama instance would prevent this test from starting.
    tags.listen(11434, "127.0.0.1");
    await once(tags, "listening");
    execFileSync(process.execPath, ["tests/startup/library.ts", data, "home"]);
    writeFileSync(
      tail,
      `#!/usr/bin/env node
const fs=require("node:fs"),args=process.argv.slice(2).join(" ");
const write=s=>fs.appendFileSync(__dirname+"/actions",s+"\\n");
if(args==="status --json" && fs.existsSync(__dirname+"/connecting"))console.log('{"BackendState":"Starting"}');
else if(args==="status --json" && fs.existsSync(__dirname+"/conflict"))console.log('{"BackendState":"Running","Self":{"DNSName":"another.example.ts.net."}}');
else if(args==="status --json")console.log(JSON.stringify({BackendState:"Running",Self:{DNSName:"desk.example.ts.net."}}));
else if(args==="serve status --json")console.log("{}");
else if(args==="serve --https=443 http://127.0.0.1:5173"){
  fetch("http://127.0.0.1:5173/api/open.html").then(res=>write(res.ok?"ready":"failed")).catch(()=>write("early"));
  process.once("SIGTERM",()=>{write("closed");process.exit(0)});
  setInterval(()=>{},1000);
}else{write("unexpected");process.exit(1);}
`,
      { mode: 0o700 },
    );
    writeFileSync(
      file("startup.json"),
      JSON.stringify({
        role: "home",
        data,
        profile: "local",
        host: "desk.example.ts.net",
        login: "reader@example.test",
        tailscale: tail,
        port: 54318,
      }),
    );
    const args = (action: string) => ["tools/startup.ts", action, dir];
    const run = () => {
      const child = spawn(process.execPath, args("run"), { stdio: "inherit" });
      children.add(child);
      return child;
    };
    const inspect = () => JSON.parse(readFileSync(file("status.json"), "utf8"));
    const actions = () =>
      existsSync(file("actions")) ? readFileSync(file("actions"), "utf8") : "";
    const until = async (test: () => boolean) => {
      const deadline = Date.now() + 24000;
      while (!test()) {
        assert(
          Date.now() < deadline,
          "timed out " +
            (existsSync(file("status.json"))
              ? inspect().code
              : "before status") +
            " " +
            actions(),
        );
        await wait(150);
      }
    };
    execFileSync(process.execPath, args("install"));
    const busy = createServer();
    busy.listen(5173, "127.0.0.1");
    await once(busy, "listening");
    try {
      assert.equal((await once(run(), "exit"))[0], 0);
      assert.equal(inspect().code, "check-existing-service");
      assert.equal(actions(), "");
    } finally {
      busy.close();
      await once(busy, "close");
    }
    rmSync(file("faulted"));
    flag("conflict");
    assert.equal((await once(run(), "exit"))[0], 0);
    assert.equal(inspect().code, "check-private-route");
    assert.equal(inspect().reader, null);
    assert.equal(actions(), "");
    rmSync(file("conflict"));
    rmSync(file("faulted"));
    // Neither a slow network nor an absent Ollama should hold the local
    // page back. A late private route is attached to this same reader.
    flag("connecting");
    tags.close();
    await once(tags, "close");
    const supervisor = run();
    await until(() => inspect().code === "running");
    const local = inspect();
    assert.equal(local.connection, "waiting");
    assert.equal(local.model, false);
    assert.equal(actions(), "");
    const response = await fetch("http://127.0.0.1:5173/api/open.html");
    assert.equal(response.status, 200);
    await response.text();
    tags.listen(11434, "127.0.0.1");
    await once(tags, "listening");
    await until(() => inspect().model);
    assert.equal(actions(), "");
    rmSync(file("connecting"));
    await until(() => actions() === "ready\n");
    assert.equal(inspect().supervisor, supervisor.pid);
    const first = inspect().reader;
    assert.equal(first, local.reader);
    assert.equal(inspect().model, true);
    assert.equal((await once(run(), "exit"))[0], 0);
    assert.equal(inspect().reader, first);
    assert.throws(() => execFileSync(process.execPath, args("idle")), {
      status: 3,
    });
    // Only terminate the newly started child of this disposable supervisor.
    assert(
      readFileSync("/proc/" + first + "/status", "utf8").includes(
        "PPid:\t" + supervisor.pid + "\n",
      ),
    );
    process.kill(first, "SIGKILL");
    await until(() => inspect().code === "backoff");
    await until(() => actions() === "ready\nclosed\nready\n");
    assert.notEqual(inspect().reader, first);
    flag("paused");
    await once(supervisor, "exit");
    assert.equal(actions(), "ready\nclosed\nready\nclosed\n");
    execFileSync(process.execPath, args("idle"));
    execFileSync(process.execPath, args("run"));
    assert.equal(inspect().code, "stopped");
    rmSync(file("paused"));
    flag("stopped");
    execFileSync(process.execPath, args("run"));
    assert.equal(inspect().code, "stopped");
    assert(requests.length > 0 && requests.every((r) => r === "GET /api/tags"));
    const db = new DatabaseSync(join(data, "feeds.sqlite"));
    try {
      assert.deepEqual(
        {
          ...db.prepare("SELECT cap_cents,enabled FROM beta_preferences").get(),
        },
        { cap_cents: 25, enabled: 0 },
      );
      db.exec(
        "UPDATE settings SET value=json_set(value,'$.id','other') WHERE name='hybrid-installation'",
      );
    } finally {
      db.close();
    }
    rmSync(file("stopped"));
    execFileSync(process.execPath, args("run"));
    assert.equal(inspect().code, "check-installation");
    assert(existsSync(file("faulted")));
  },
);

test(
  "a supervisor lost during startup cannot leave a writable library behind a successful stop probe",
  { timeout: 20000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "reading lost parent "));
    const data = join(dir, "private");
    const database = join(data, "feeds.sqlite");
    writeFileSync(join(dir, "startup.json"), JSON.stringify({ data }));
    const probe = () =>
      execFileSync(process.execPath, ["tools/startup.ts", "idle", dir]);
    const child = fork("service/main.ts", ["--supervised"], {
      stdio: ["ignore", "ignore", "inherit", "ipc"],
      env: { READING_BOX_DATA_DIR: data },
    });
    const exit = once(child, "exit");
    try {
      assert.deepEqual(await once(child, "message"), ["locked", undefined]);
      // No supervisor process holds the launcher lock. The reader itself
      // must still block a backup even before its library is opened.
      assert.throws(probe, { status: 4 });
      assert(!existsSync(database));
      child.disconnect();
      assert.equal((await exit)[0], 1);
      probe();
      assert(!existsSync(database));
    } finally {
      if (child.exitCode === null && !child.signalCode) {
        child.kill();
        await exit;
      }
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
